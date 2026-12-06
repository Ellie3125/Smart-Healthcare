import http from 'k6/http';
import exec from 'k6/execution';
import { SharedArray } from 'k6/data';
import { Counter, Trend } from 'k6/metrics';

const mode = __ENV.MODE || 'normal';
const rate = Number(__ENV.RATE || 5);
const seconds = Number(__ENV.SECONDS || 30);
const runId = __ENV.RUN_ID || `${mode}-${rate}`;
const baseUrl = (__ENV.BASE_URL || 'http://sh-w5-02-nginx').replace(/\/$/, '');
const host = __ENV.PUBLIC_HOST || 'patient.w5-02.test';
const fixturePath = __ENV.FIXTURE || '/fixtures/sessions.json';
if (!['normal', 'contention'].includes(mode)) throw new Error('MODE must be normal or contention');
if (!Number.isInteger(rate) || rate < 1 || !Number.isInteger(seconds) || seconds < 1)
  throw new Error('RATE and SECONDS must be positive integers');
if (!/^[a-zA-Z0-9_-]+$/.test(runId)) throw new Error('RUN_ID must contain only letters, digits, dash or underscore');

const actors = new SharedArray('authenticated patients', () => JSON.parse(open(fixturePath)).actors);
const sessions = JSON.parse(open(fixturePath)).sessions;
// One spare patient covers an iteration scheduled exactly at the duration boundary.
if (actors.length < rate * seconds + 1 || !sessions.length) throw new Error('Not enough fresh patients or doctor sessions');
if (mode === 'normal' && sessions.some((s, i) => Math.max(0, Math.ceil((rate * seconds + 1 - i) / sessions.length)) > s.capacity))
  throw new Error('Normal load exceeds available capacity; use more sessions or reduce the rate');

const holdDuration = new Trend('hold_duration', true);
const heldDuration = new Trend('held_duration', true);
const holdRequests = new Counter('hold_requests');
const held = new Counter('held_201');
const accepted = new Counter('accepted_202');
const conflicts = new Counter('conflict_409');
const full = new Counter('full_409');
const limited = new Counter('limited_429');
const serverErrors = new Counter('server_5xx');
const other = new Counter('other_status');
const unexpected = new Counter('unexpected_responses');
const exhausted = new Counter('fixture_exhausted');

export const options = {
  scenarios: {
    booking: {
      executor: 'constant-arrival-rate', rate, timeUnit: '1s', duration: `${seconds}s`,
      preAllocatedVUs: Math.max(10, rate), maxVUs: Math.max(40, rate * 4), gracefulStop: '30s',
    },
  },
  summaryTrendStats: ['avg', 'min', 'max', 'p(95)', 'p(99)'],
  systemTags: ['status', 'method', 'name', 'scenario', 'expected_response'],
  thresholds: {
    unexpected_responses: ['count==0'],
    dropped_iterations: ['count==0'], hold_requests: ['count>0'], held_201: ['count>0'],
  },
};

function jsonField(response, name) {
  try { return response.json(name); }
  catch (_) { return null; }
}

export default function () {
  const index = exec.scenario.iterationInTest;
  if (index >= actors.length) {
    exhausted.add(1);
    unexpected.add(1); // Không tái dùng bệnh nhân để vô tình benchmark replay/AlreadyHeld.
    return;
  }
  const actor = actors[index];
  if (!actor.accessToken || !actor.patientId || !actor.bookingAttemptId) { unexpected.add(1); return; }
  const session = sessions[mode === 'contention' ? 0 : index % sessions.length];
  const headers = {
    Host: host, Authorization: `Bearer ${actor.accessToken}`, 'Content-Type': 'application/json',
    'Cf-Connecting-Ip': actor.clientIp,
  };
  const response = http.post(`${baseUrl}/api/scheduling/patient/booking-attempts/${actor.bookingAttemptId}/hold?loadRun=${runId}`, JSON.stringify({
    doctorId: session.doctorId, serviceDate: session.serviceDate,
  }), { headers: { ...headers, 'Idempotency-Key': `${runId}-hold-${index}` }, tags: { name: 'hold' }, timeout: '30s' });
  holdRequests.add(1);
  holdDuration.add(response.timings.duration);
  held.add(response.status === 201 ? 1 : 0);
  accepted.add(response.status === 202 ? 1 : 0);
  conflicts.add(response.status === 409 ? 1 : 0);
  limited.add(response.status === 429 ? 1 : 0);
  serverErrors.add(response.status >= 500 ? 1 : 0);
  other.add([201, 202, 409, 429].includes(response.status) || response.status >= 500 ? 0 : 1);
  const isFull = response.status === 409 && jsonField(response, 'code') === 'Full';
  full.add(isFull ? 1 : 0);
  unexpected.add(response.status === 201 || (mode === 'contention' && isFull) ? 0 : 1);
  if (response.status === 201) heldDuration.add(response.timings.duration);
}

// Chỉ xuất metrics tổng hợp; không xuất fixture, JWT, password hoặc request/response body.
export function handleSummary(data) {
  const values = name => data.metrics[name]?.values;
  const count = name => values(name)?.count || 0;
  const result = {
    runId, mode, targetHoldsPerSecond: rate, seconds, doctorSessions: mode === 'contention' ? 1 : sessions.length,
    holdRequests: count('hold_requests'), holdRequestsPerSecond: values('hold_requests')?.rate || 0,
    httpRequestsPerSecond: values('http_reqs')?.rate || 0,
    allHoldsMs: values('hold_duration') || null, successfulHoldsMs: values('held_duration') || null,
    status: { held201: count('held_201'), accepted202: count('accepted_202'), conflict409: count('conflict_409'),
      full409: count('full_409'), limited429: count('limited_429'), server5xx: count('server_5xx'), other: count('other_status') },
    unexpectedResponses: count('unexpected_responses'),
    fixtureExhausted: count('fixture_exhausted'), iterations: count('iterations'),
    droppedIterations: count('dropped_iterations'),
  };
  const output = JSON.stringify(result, null, 2);
  return { [`/results/${runId}.json`]: output, stdout: output + '\n' };
}
