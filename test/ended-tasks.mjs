/**
 * dsh-schedule-session-target — 已结束任务回归测试。
 *
 * 回归：一次性任务投递完成后，官方任务状态变为 ended（旧版持久化为 inactive）。
 * 这类任务不应再出现在「执行会话」控制条里；paused 只是暂停，仍应保留并如实标注。
 *
 * 运行：node schedule-session-target/test/ended-tasks.mjs
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { apply } = await import('../lib/index.js');

const failures = [];
function check(label, condition, detail) {
  if (condition) {
    console.log('  ok  ' + label);
    return;
  }
  failures.push(label + (detail === undefined ? '' : ' — ' + detail));
  console.log('  FAIL ' + label + (detail === undefined ? '' : ' — ' + detail));
}

const SET_PATH = '/plugins/schedule-session-target/set';
const STATE_PATH = '/plugins/schedule-session-target/state';
const SESSION = 'session-orig';
const ORIGINAL_HOME = process.env.DSH_HOME;

class FakeSessionController {
  constructor() {
    this.created = [];
  }
  async resolveAgent(sessionId) {
    return { agent: { sessionId, session: { header: { id: sessionId } } } };
  }
  async create(request) {
    const sessionId = 'session-new-' + (this.created.length + 1);
    this.created.push({ sessionId, request });
    return { sessionId };
  }
  async rename(request) {
    return { title: request.title, seq: 1 };
  }
  async list() {
    return { items: [] };
  }
}

function makeHost(catalog) {
  const controller = new FakeSessionController();
  const routes = new Map();
  const log = [];
  const ctx = {
    sessionController: controller,
    sessions: { get: () => ({ header: { cwd: 'C:\\workspace\\demo', agentPreset: 'default' } }) },
    schedule: { catalog: async () => catalog.slice() },
    webServer: {
      register: (route) => {
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      },
    },
    effect: (fn) => {
      const result = fn();
      return typeof result === 'function' ? result : () => {};
    },
    get: () => undefined,
    logger: { info: (message) => log.push('info ' + message), warn: (message) => log.push('warn ' + message) },
  };
  return { ctx, controller, routes, log };
}

function fakeResponse() {
  const state = { status: 0, body: '' };
  return {
    state,
    writeHead(status) {
      state.status = status;
    },
    end(body) {
      state.body = body;
      state.json = JSON.parse(body);
    },
  };
}

async function callRoute(routes, path, url = path) {
  const response = fakeResponse();
  await routes.get(path).handler({ url }, response);
  await new Promise((resolve) => setTimeout(resolve, 20));
  return response.state;
}

function withHome(run) {
  const home = mkdtempSync(join(tmpdir(), 'sst-ended-'));
  process.env.DSH_HOME = home;
  return Promise.resolve(run(home)).finally(() => {
    process.env.DSH_HOME = ORIGINAL_HOME;
    rmSync(home, { recursive: true, force: true });
  });
}

function seedState(home, value) {
  mkdirSync(join(home, 'storages'), { recursive: true });
  writeFileSync(join(home, 'storages', 'schedule_session_target.json'), JSON.stringify(value), 'utf8');
}

function readState(home) {
  return JSON.parse(readFileSync(join(home, 'storages', 'schedule_session_target.json'), 'utf8'));
}

function task(id, status, extra = {}) {
  return {
    id,
    sessionId: SESSION,
    status,
    kind: 'every',
    everySeconds: 300,
    title: '任务' + id,
    scheduledAt: new Date(Date.now() - 60_000).toISOString(),
    ...extra,
  };
}

function runRecord(id, runSessionId, extra = {}) {
  return {
    key: SESSION + '|' + id,
    sessionId: SESSION,
    id,
    title: '任务' + id,
    at: '2026-12-20T10:00:00.000Z',
    runSessionId,
    fallback: false,
    manual: false,
    ...extra,
  };
}

console.log('1 — ended / inactive 从列表消失，paused 保留并如实返回状态');
await withHome(async (home) => {
  seedState(home, {
    version: 1,
    targets: {
      [SESSION + '|live']: 'new',
      [SESSION + '|paused']: 'new',
      [SESSION + '|done']: 'new',
      [SESSION + '|legacy']: 'new',
    },
    runs: [
      runRecord('live', 'session-live'),
      runRecord('paused', 'session-paused'),
      runRecord('done', 'session-done'),
      runRecord('legacy', 'session-legacy'),
    ],
  });
  const { ctx, routes } = makeHost([
    task('live', 'active'),
    task('paused', 'paused'),
    task('done', 'ended', { kind: 'at' }),
    task('legacy', 'inactive', { kind: 'after' }),
  ]);
  apply(ctx);
  const state = await callRoute(routes, STATE_PATH);
  const ids = state.json.tasks.map((entry) => entry.id).sort();
  check('只剩 active 与 paused', JSON.stringify(ids) === JSON.stringify(['live', 'paused']), JSON.stringify(ids));
  check('active 状态原样返回', state.json.tasks.find((entry) => entry.id === 'live')?.status === 'active');
  check('paused 未被误标为 active', state.json.tasks.find((entry) => entry.id === 'paused')?.status === 'paused');
  check('新会话计数只算仍显示的任务', state.json.tasks.filter((entry) => entry.target === 'new').length === 2);

  const persisted = readState(home);
  check('ended 的目标选择保留，重新启用时不丢', persisted.targets[SESSION + '|done'] === 'new');
  check('旧版 inactive 的目标选择保留', persisted.targets[SESSION + '|legacy'] === 'new');
  check('ended 的运行记录保留', persisted.runs.some((record) => record.id === 'done' && record.runSessionId === 'session-done'));
});

console.log('2 — 一次性任务刚结束即隐藏，官方重新启用后恢复显示与原设置');
await withHome(async (home) => {
  const catalog = [task('once', 'active', { kind: 'at', title: '一次性提醒' })];
  seedState(home, {
    version: 1,
    targets: { [SESSION + '|once']: 'new' },
    runs: [runRecord('once', 'session-new-1')],
  });
  const { ctx, routes } = makeHost(catalog);
  apply(ctx);

  let state = await callRoute(routes, STATE_PATH);
  check('结束前仍在列表', state.json.tasks.length === 1 && state.json.tasks[0].target === 'new');
  check('结束前保留上次执行', state.json.tasks[0].lastRun?.runSessionId === 'session-new-1');

  catalog[0].status = 'ended';
  state = await callRoute(routes, STATE_PATH);
  check('任务结束后立即从列表消失', state.json.tasks.length === 0, JSON.stringify(state.json.tasks));

  catalog[0].status = 'active';
  state = await callRoute(routes, STATE_PATH);
  check('重新启用后恢复显示', state.json.tasks.length === 1 && state.json.tasks[0].id === 'once');
  check('重新启用后恢复新会话设置', state.json.tasks[0].target === 'new', JSON.stringify(state.json.tasks[0]));
  check('重新启用后恢复上次执行记录', state.json.tasks[0].lastRun?.runSessionId === 'session-new-1');
});

console.log('3 — 已结束/已暂停任务不会参与到点重定向或触发混合模式告警');
await withHome(async (home) => {
  seedState(home, {
    version: 1,
    targets: { [SESSION + '|done']: 'new', [SESSION + '|paused']: 'new' },
    runs: [],
  });
  const { ctx, controller, routes, log } = makeHost([
    task('live', 'active'),
    task('paused', 'paused'),
    task('done', 'ended', { kind: 'at' }),
  ]);
  apply(ctx);
  const state = await callRoute(routes, STATE_PATH);
  const byId = new Map(state.json.tasks.map((entry) => [entry.id, entry]));
  check('列表只有 active 与 paused',
    state.json.tasks.length === 2 && byId.has('live') && byId.has('paused'),
    JSON.stringify([...byId.keys()]));
  check('到点的 active 任务仍是关联会话模式', byId.get('live')?.target === 'session');

  const resolved = await controller.resolveAgent(SESSION);
  check('没有为已结束/已暂停任务新建会话', controller.created.length === 0, 'created=' + controller.created.length);
  check('仍投递回关联会话', resolved.agent.sessionId === SESSION, JSON.stringify(resolved));
  check('没有把隐藏任务误报为混合批次',
    !log.some((line) => line.includes('混有关联会话模式')),
    JSON.stringify(log.filter((line) => line.startsWith('warn'))));
});

if (failures.length > 0) {
  console.error('\n' + failures.length + ' 项失败：');
  for (const failure of failures) console.error(' - ' + failure);
  process.exitCode = 1;
} else {
  console.log('\n全部通过。');
}
