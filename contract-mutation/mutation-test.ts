import { z } from 'zod';
import { request } from '@playwright/test';
import OpenAI from 'openai';
import * as dotenv from 'dotenv';
import * as fs from 'fs';

dotenv.config();

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// Real contract discovered from API exploration
const RegisterSchema = z.object({
  first_name: z.string().min(1).max(100),
  last_name: z.string().min(1).max(100),
  email: z.string().email(),
  password: z.string().min(8),
  dob: z.string().optional(),
  address: z.array(z.string()).optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  country: z.string().optional(),
  postcode: z.string().optional(),
  phone: z.string().optional(),
});

interface MutationResult {
  payloadNumber: number;
  mutation: string;
  payload: Record<string, unknown>;
  statusCode: number;
  responseBody: string;
  classification: string;
  finding: string;
  severity: string;
}

async function generateMutations(): Promise<Array<{mutation: string, payload: Record<string, unknown>}>> {
  console.log('\n[GKO] Generating 50 adversarial payloads via Claude...');

  const prompt = `You are a security and contract testing expert.

Generate exactly 50 adversarial test payloads for this API endpoint:
POST https://api.practicesoftwaretesting.com/users/register

Required fields: first_name (string), last_name (string), email (string email), password (string min 8)
Optional fields: dob (date string), address (array of strings), city, state, country, postcode, phone

Known bugs already found:
- address as plain string is accepted silently (should be array)
- city/state/country at root level are ignored

Base valid payload:
{"first_name":"Test","last_name":"User","email":"test@example.com","password":"GkoTest@9876!"}

Generate 50 mutations across these categories (8-9 each):
1. TYPE_MUTATION: wrong data types
2. BOUNDARY_MUTATION: empty, very long, special chars
3. INJECTION_MUTATION: SQL injection, XSS, command injection
4. SEMANTIC_MUTATION: valid format but meaningless values
5. MISSING_FIELD_MUTATION: remove required fields one at a time
6. EXTRA_FIELD_MUTATION: unknown fields, nested objects

Use unique email mutation01@gkotest.com through mutation50@gkotest.com.
Use password "GkoTest@9876!" for all valid password fields.

Respond with ONLY a JSON array, no markdown:
[{"mutation":"TYPE_MUTATION: first_name as integer","payload":{...}},...]`;

  const response = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.8,
    max_tokens: 16000,
  });

  const content = response.choices[0].message.content || '[]';
  let clean = content.replace(/```json|```/g, '').trim();

  // Extract just the array portion
  const arrayStart = clean.indexOf('[');
  const arrayEnd = clean.lastIndexOf(']');
  
  if (arrayStart !== -1 && arrayEnd !== -1) {
    clean = clean.substring(arrayStart, arrayEnd + 1);
  } else if (arrayStart !== -1) {
    // Array was truncated - find last complete object and close it
    clean = clean.substring(arrayStart);
    const lastComplete = clean.lastIndexOf('},');
    if (lastComplete > 0) {
      clean = clean.substring(0, lastComplete + 1) + ']';
    }
  }

  // Remove any control characters that break JSON
  clean = clean.replace(/[\x00-\x1F\x7F]/g, (char) => {
    if (char === '\n' || char === '\r' || char === '\t') return ' ';
    return '';
  });

  let mutations;
  try {
    mutations = JSON.parse(clean);
  } catch (e) {
    // Last resort: extract individual objects manually
    console.log('[GKO] JSON parse failed, extracting objects manually...');
    const objects: Array<{mutation: string, payload: Record<string, unknown>}> = [];
    const regex = /\{[^{}]*"mutation"[^{}]*"payload"[^{}]*\{[^{}]*\}[^{}]*\}/g;
    const matches = clean.match(regex) || [];
    for (const match of matches) {
      try {
        objects.push(JSON.parse(match));
      } catch {}
    }
    mutations = objects;
  }

  console.log(`[GKO] Generated ${mutations.length} payloads`);
  return mutations;
}

async function classifyResponse(
  mutation: string,
  payload: Record<string, unknown>,
  statusCode: number,
  responseBody: string
): Promise<{ classification: string; finding: string; severity: string }> {

  const prompt = `Classify this API response to an adversarial payload.

Mutation: ${mutation}
Payload: ${JSON.stringify(payload)}
Status: ${statusCode}
Response: ${responseBody}

Categories:
- CORRECT_REJECTION: 4xx with clear error message (good)
- SILENT_ACCEPTANCE: 200/201 but accepted invalid data (bug)
- SERVER_CRASH: 500 unhandled exception (critical bug)
- INCONSISTENT: unexpected behavior
- EXPECTED_PASS: valid enough to pass

JSON only:
{"classification":"...","finding":"one sentence","severity":"CRITICAL|HIGH|MEDIUM|LOW|INFO"}`;

  const response = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [{ role: 'user', content: prompt }],
    response_format: { type: 'json_object' },
    temperature: 0.1,
  });

  return JSON.parse(response.choices[0].message.content || '{}');
}

async function runMutationTests() {
  console.log('\n╔══════════════════════════════════════════════════╗');
  console.log('║   GatekeeperOps Contract Mutation Testing        ║');
  console.log('║   Target: POST /users/register                   ║');
  console.log('║   practicesoftwaretesting.com Toolshop API       ║');
  console.log('╚══════════════════════════════════════════════════╝');

  const mutations = await generateMutations();

  const context = await request.newContext({
    baseURL: 'https://api.practicesoftwaretesting.com',
    extraHTTPHeaders: { 'Content-Type': 'application/json' },
  });

  const results: MutationResult[] = [];

  console.log(`\n[GKO] Running ${mutations.length} payloads against live API...\n`);

  for (let i = 0; i < mutations.length; i++) {
    const { mutation, payload } = mutations[i];

    try {
      const response = await context.post('/users/register', { data: payload });
      const statusCode = response.status();
      const responseBody = await response.text();

      const { classification, finding, severity } = await classifyResponse(
        mutation, payload, statusCode, responseBody
      );

      results.push({
        payloadNumber: i + 1,
        mutation,
        payload,
        statusCode,
        responseBody: responseBody.slice(0, 200),
        classification,
        finding,
        severity,
      });

      const icon =
        classification === 'SERVER_CRASH'      ? '💥' :
        classification === 'SILENT_ACCEPTANCE'  ? '🔴' :
        classification === 'CORRECT_REJECTION'  ? '✅' :
        classification === 'INCONSISTENT'       ? '🟡' : '⚪';

      console.log(`${icon} [${i+1}/50] ${statusCode} | ${classification} | ${mutation.split(':')[0]}`);

      if (classification === 'SERVER_CRASH' || classification === 'SILENT_ACCEPTANCE') {
        console.log(`        FINDING: ${finding}`);
      }

    } catch (err) {
      console.error(`[${i+1}] Request failed:`, err);
    }

    await new Promise(r => setTimeout(r, 300));
  }

  await context.dispose();

  // Calculate score
  const crashes    = results.filter(r => r.classification === 'SERVER_CRASH').length;
  const silent     = results.filter(r => r.classification === 'SILENT_ACCEPTANCE').length;
  const correct    = results.filter(r => r.classification === 'CORRECT_REJECTION').length;
  const inconsistent = results.filter(r => r.classification === 'INCONSISTENT').length;
  const passed     = results.filter(r => r.classification === 'EXPECTED_PASS').length;
  const score      = Math.max(0, Math.round(100 - (crashes * 15) - (silent * 8) - (inconsistent * 3)));

  console.log('\n╔══════════════════════════════════════════════════╗');
  console.log('║           CONTRACT MUTATION REPORT               ║');
  console.log('╚══════════════════════════════════════════════════╝\n');
  console.log(`API:                   POST /users/register`);
  console.log(`Mutations tested:      ${results.length}`);
  console.log(`──────────────────────────────────────────────────`);
  console.log(`✅ Correct rejections:   ${correct}  (${Math.round(correct/results.length*100)}%)`);
  console.log(`🔴 Silent acceptances:   ${silent}  (${Math.round(silent/results.length*100)}%)  ← BUGS`);
  console.log(`💥 Server crashes:       ${crashes}  (${Math.round(crashes/results.length*100)}%)  ← CRITICAL`);
  console.log(`🟡 Inconsistent:         ${inconsistent}  (${Math.round(inconsistent/results.length*100)}%)`);
  console.log(`⚪ Expected passes:      ${passed}  (${Math.round(passed/results.length*100)}%)`);
  console.log(`──────────────────────────────────────────────────`);
  console.log(`CONTRACT HEALTH SCORE:   ${score}/100\n`);

  // Critical findings
  const critical = results.filter(r =>
    r.classification === 'SERVER_CRASH' || r.classification === 'SILENT_ACCEPTANCE'
  );

  if (critical.length > 0) {
    console.log('⚠️  CRITICAL FINDINGS:\n');
    critical.forEach((f, i) => {
      console.log(`${i+1}. [${f.severity}] ${f.classification}`);
      console.log(`   Mutation: ${f.mutation}`);
      console.log(`   Payload:  ${JSON.stringify(f.payload).slice(0, 120)}`);
      console.log(`   Finding:  ${f.finding}`);
      console.log(`   Response: ${f.statusCode} - ${f.responseBody.slice(0, 100)}\n`);
    });
  }

  // Save report
  fs.writeFileSync(
    './mutation-report.json',
    JSON.stringify({
      timestamp: new Date().toISOString(),
      target: 'POST https://api.practicesoftwaretesting.com/users/register',
      totalMutations: results.length,
      summary: { crashes, silent, correct, inconsistent, passed },
      contractHealthScore: score,
      criticalFindings: critical,
      allResults: results,
    }, null, 2)
  );

  console.log('[GKO] Full report saved: mutation-report.json');
  console.log('[GKO] This is one layer of what GatekeeperOps runs autonomously.\n');
}

runMutationTests().catch(console.error);