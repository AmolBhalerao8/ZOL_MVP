# Contributing to ZOL Vapi Outbound MVP

## Getting Started

1. Clone the repository
2. Copy `.env.example` to `.env` and fill in your values:
   - `DATABASE_URL` - Neon PostgreSQL connection string
   - `REDIS_URL` - Upstash Redis connection string
   - `VAPI_API_KEY` - Your Vapi API key
   - `BASE_URL` - Your ngrok URL (for webhooks)
3. Install dependencies: `npm install`
4. Generate Prisma client: `npx prisma generate`
5. Run migrations: `npx prisma db push`
6. Start ngrok: `ngrok http 3000` (update BASE_URL in .env)
7. Start dev server: `npm run dev`
8. Start worker (separate terminal): `npm run worker:dev`

## Project Structure

```
zol-vapi-outbound-mvp/
├── src/
│   ├── api/           # Express routes and webhooks
│   │   ├── routes.ts      # REST API endpoints
│   │   └── webhooks.ts    # Vapi webhook handlers
│   ├── config/        # Configuration and env validation
│   ├── ingest/        # CSV upload and lead ingestion
│   ├── lib/           # Shared utilities
│   │   ├── db.ts          # Prisma client
│   │   ├── logger.ts      # Pino logger
│   │   ├── phone.ts       # Phone normalization
│   │   └── redis.ts       # Redis connection
│   ├── ui/            # Static dashboard HTML
│   ├── vapi/          # Vapi API client
│   └── worker/        # BullMQ workers
│       ├── call_scheduler.ts  # Main call scheduling worker
│       ├── sms_worker.ts      # SMS fallback worker
│       └── queues.ts          # Queue definitions
├── prisma/            # Database schema
├── tests/             # Test files
├── docs/              # Documentation
└── examples/          # Sample files and API examples
```

## Development Workflow

### Branch Naming
- `feature/` - New features
- `fix/` - Bug fixes
- `refactor/` - Code refactoring
- `docs/` - Documentation updates

### Before Committing
1. Run tests: `npm test`
2. Run linter: `npm run lint`
3. Run type check: `npm run typecheck`

### Code Style
- Use TypeScript strict mode
- Follow existing patterns in the codebase
- Add JSDoc comments for public functions
- Keep functions small and focused

## Key Files to Know

| File | Purpose |
|------|---------|
| `src/index.ts` | Express server entry point |
| `src/worker/index.ts` | Worker process entry point |
| `src/worker/call_scheduler.ts` | **Critical** - 30-second guarantee logic |
| `src/api/webhooks.ts` | Vapi event handling |
| `src/ingest/csv_upload.ts` | Lead ingestion pipeline |
| `prisma/schema.prisma` | Database schema |

## Environment Variables

See `.env.example` for all required variables. Key ones:
- `VAPI_API_KEY` - Your Vapi API key
- `VAPI_PHONE_NUMBER_ID` - Vapi phone number ID
- `DATABASE_URL` - PostgreSQL connection string
- `REDIS_URL` - Redis connection string

## Testing

```bash
# Run all tests
npm test

# Run tests in watch mode
npm run test:watch

# Run with coverage
npm run test:coverage
```

## Database

```bash
# Generate Prisma client
npm run db:generate

# Push schema changes (dev)
npm run db:push

# Create migration (production)
npm run db:migrate

# Open Prisma Studio
npm run db:studio
```
