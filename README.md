# Distributed Wagering Processor

Serviço financeiro distribuído para processamento de transações de apostas de múltiplos provedores, construído com **Bun 1.x**, **NestJS**, **TypeScript (`strict`)**, **MikroORM**, **PostgreSQL** e **AWS SQS (MiniStack)**.

## Pré-requisitos

- [Bun 1.x](https://bun.sh/)
- [Docker & Docker Compose](https://docs.docker.com/compose/)

## Setup Local

```bash
# 1. Instalar dependências
bun install

# 2. Configurar variáveis de ambiente
cp .env.example .env

# 3. Subir infraestrutura (PostgreSQL + MiniStack SQS)
docker compose up -d postgres ministack sqs-init

# 4. Aplicar migrations
bun run migration:up

# 5. Iniciar em modo desenvolvimento
bun run start:dev
```

## Subir Stack Completa (3 Réplicas + Nginx LB)

```bash
docker compose up --build
```

## Comandos Úteis

| Comando | Descrição |
|---|---|
| `bun run start:dev` | Inicia a aplicação em modo watch |
| `bun run build` | Compila a aplicação para `dist/` |
| `bun run typecheck` | Verificação estrita de tipos (`tsc --noEmit`) |
| `bun run lint` | Análise estática com ESLint |
| `bun run migration:up` | Aplica migrations pendentes |
| `bun run migration:down` | Reverte a última migration |
| `bun test` | Executa todas as suítes de testes |
| `bun run test:unit` | Testes unitários de domínio |
| `bun run test:integration` | Testes de integração com PostgreSQL e MiniStack reais |
| `bun run test:concurrency` | Testes de concorrência real |

## Endpoints Principais

- `POST /wallets` — Criação de carteira (com `OPENING` + lançamento `CREDIT` quando `initialBalance > 0`).
- `GET /wallets/:walletId` — Consulta de saldo e versão.
- `GET /wallets/:walletId/ledger?cursor=...&limit=50` — Consulta paginada do ledger por cursor opaco.
- `POST /wallets/:walletId/reconciliation` — Reconciliação entre saldo materializado e soma do ledger.
- `POST /wagering/transactions` — Submissão idempotente (`Idempotency-Key` obrigatória) de `BET`, `WIN`, `LOSS`, `REFUND` e `ROLLBACK`.
- `GET /wagering/transactions/:transactionId` — Consulta por ID interno.
- `GET /providers/:providerId/wagering/transactions/:externalTransactionId` — Consulta por ID do provedor.
- `GET /health/live`, `GET /health/ready` e `GET /metrics` — Health checks e métricas Prometheus.

Mais detalhes em [`ARCHITECTURE.md`](./ARCHITECTURE.md).
