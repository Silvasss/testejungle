# Architecture Decisions

## 1. Estrutura em Camadas (DDD / Hexagonal)

```text
src/
  domain/          # Agregados, Entidades, Value Objects (Money), Eventos e Erros (sem deps de ORM/Nest)
  application/     # Casos de uso, avaliador de regras e porta Unit of Work
  infrastructure/  # MikroORM + PostgreSQL, migrations, consumidor SQS, workers Outbox/PendingRef, métricas
  presentation/    # Controllers HTTP, DTOs, GlobalExceptionFilter, ProviderAuthGuard
  shared/          # Serialização JSON canônica e hash SHA-256
```

## 2. ORM, Precisão Monetária e Schema

- **MikroORM (`@mikro-orm/postgresql`)**: utilizado com `em.fork({ clear: true })` e `forked.transactional()` para isolar o Unit of Work por operação e aplicar locks pessimistas (`LockMode.PESSIMISTIC_WRITE`).
- **`Money`**: implementado com `decimal.js` em escala fixa de 2 casas decimais, imutável e multi-moeda. Persistido no PostgreSQL em colunas `NUMERIC(20, 2)` + `CHAR(3)` mapeadas como `string` (sem uso de `number`/`float`).
- **Constraints no Banco (`Migration20261207000000_InitialSchema`)**:
  - `wallets`: `UNIQUE (player_id, currency)` e `CHECK (balance >= 0)`.
  - `wager_transactions`: `UNIQUE (idempotency_key)` e `UNIQUE (provider_id, external_transaction_id)`.
  - `wallet_ledger_entries`: append-only no código (`Object.freeze`), `UNIQUE (wallet_id, transaction_id)` e `CHECK (balance_after >= 0)`.
  - `inbox_messages`: `PRIMARY KEY (consumer_name, message_id)`.

## 3. Concorrência e Idempotência

- **Unidade de concorrência (`walletId`)**: o processamento adquire lock de linha (`SELECT ... FOR UPDATE`) apenas na carteira alvo, permitindo processamento paralelo entre carteiras distintas e funcionamento seguro com múltiplas réplicas.
- **Idempotência persistente**: o `payloadHash` é calculado via SHA-256 de um JSON canônico (chaves ordenadas) dos campos de negócio. Requisições repetidas com mesmo hash retornam `idempotentReplay: true`; payloads divergentes com a mesma chave retornam `409 Conflict`.
- **Status HTTP**: `201` (wallet criada), `200` (`PROCESSED`), `202` (`PENDING_REFERENCE`), `400` (validação), `404` (não encontrado), `409` (conflito de idempotência/wallet duplicada), `422` (`REJECTED` por regra de negócio com `failureCode`) e `503` (erro transitório de infraestrutura).

## 4. Mensageria (Inbox, Outbox e Referências Fora de Ordem)

- **SQS Consumer (`wager-transactions.fifo`)**: reutiliza o `ProcessWagerTransactionUseCase`, deduplica mensagens via `inbox_messages` na mesma transação SQL e executa `DeleteMessage` (`ack`) somente após o commit. Mensagens com falha não recebem `ack` e seguem a `RedrivePolicy` (`maxReceiveCount = 3`) para a `wager-transactions-dlq.fifo`.
- **Transactional Outbox**: eventos (`WagerTransactionProcessed`, `WagerTransactionRejected`, `WalletBalanceChanged`, `WagerTransactionPendingReference`) são gravados na mesma transação SQL e publicados pelo `OutboxPublisherWorker` usando `FOR UPDATE SKIP LOCKED`.
- **Referências fora de ordem (`PENDING_REFERENCE`)**: `REFUND` e `ROLLBACK` cuja transação referenciada ainda não chegou são reprocessados pelo `PendingReferenceWorker` com backoff exponencial até o limite de tentativas, sendo marcados como `REJECTED` (`REFERENCE_NOT_FOUND`) ao esgotar o limite.

## 5. Autenticação (Ponto de Extensão)

- Os endpoints `/health/live`, `/health/ready` e `/metrics` são públicos (`@Public()`).
- `ProviderAuthGuard` e a porta `ProviderIdentityPort` estão registrados como ponto de extensão explícito para validação futura de tokens OIDC/JWT emitidos por um IdP externo (Keycloak ou Zitadel via Client Credentials M2M, validando a claim `provider_id` contra o `providerId` da requisição).

## 6. Limitações Conhecidas

- O envio da Outbox publica mensagens individualmente no SQS (`SendMessageCommand`); em alto volume, pode evoluir para `SendMessageBatchCommand` ou CDC.
- A reconciliação soma os lançamentos da carteira sob lock de linha; para carteiras com histórico muito extenso, snapshots periódicos e particionamento temporal das tabelas de ledger/outbox são recomendados.
