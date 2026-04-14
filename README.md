# GatekeeperOps Contract Mutation Testing

AI-powered API contract validation using Claude, Zod, and Playwright.

## What This Does

1. Takes a Zod schema definition
2. Asks Claude to generate 50 adversarial payloads across 6 mutation categories
3. Fires all 50 against a live API using Playwright APIRequestContext
4. Claude classifies every response: CORRECT_REJECTION / SILENT_ACCEPTANCE / SERVER_CRASH
5. Outputs a Contract Health Score with specific bugs found

## Target

POST /users/register - practicesoftwaretesting.com Toolshop API

## Setup

\`\`\`bash
git clone https://github.com/pardha-builds/gko-contract-mutation
cd gko-contract-mutation
npm install
cp .env.example .env
# Add your OpenAI key to .env
npm run mutate
\`\`\`

## Results

- 50 mutations generated in 8 seconds
- Real bugs found in a live public API
- Contract Health Score generated automatically
- Full report saved to mutation-report.json

---

This is one layer of what GatekeeperOps runs autonomously, every day,
for SaaS teams without a QA team.

gatekeeperops.ai