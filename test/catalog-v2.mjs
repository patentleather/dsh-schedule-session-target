/**
 * dsh-schedule-session-target — 官方新版 catalog 形状回归测试。
 *
 * 官方当前目录条目把会话放在 `target.sessionId`（顶层不再有 sessionId）：
 *  - 列表 / 立即执行 / 定时重定向必须用 target.sessionId 定位任务；
 *  - 旧实现误存的 `"undefined|<id>"` 设置应自动迁回规范键，用户无需重选；
 *  - 旧版顶层 sessionId 形状仍由其余测试文件覆盖。
 *
 * 运行：node schedule-session-target/test/catalog-v2.mjs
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
const RUN_PATH = '/plugins/schedule-session-target/run';
const STATE_PATH = '/plugins/schedule-session-target/state';
const SESSION = 'session-orig';
const ORIGINAL_HOME = process.env.DSH_HOME;

class FakeSessionController {
  constructor() {
    this.created = [];
    this.renamed = [];
    this.prompts = [];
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
    this.renamed.push(request);
    return { title: request.title, seq: this.renamed.length };
  }
  async prompt(request) {
    this.prompts.push(request);
    return { accepted: true };
  }
  async list() {
    return { items: [] };
  }
}

function makeHost(catalog) {
  const controller = new FakeSessionController();
  const routes = new Map();
  const log = [];
  const flushes = [];
  const ctx = {
    sessionController: controller,
    sessions: {
      get: () => ({ header: { cwd: 'C:\\workspace\\demo', agentPreset: 'standard' } }),
      flush: async (session) => { flushes.push(session); },
    },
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
  return { ctx, controller, routes, log, flushes };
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
  const home = mkdtempSync(join(tmpdir(), 'sst-v2-'));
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

/** 官方当前（v2）目录条目：顶层无 sessionId，目标在 target.sessionId。 */
function v2task(id, extra = {}) {
  const target = extra.target ?? { kind: 'session', sessionId: SESSION };
  const { target: _ignored, ...rest } = extra;
  return {
    id,
    kind: 'rrule',
    rrule: 'DTSTART;TZID=Asia/Shanghai:20261222T090000\nRRULE:FREQ=DAILY;COUNT=1',
    title: '任务' + id,
    prompt: '做点有用的事',
    scheduledAt: new Date(Date.now() + 600_000).toISOString(),
    status: 'active',
    target,
    involvedSessionIds: [SESSION],
    ...rest,
  };
}

console.log('1 — v2 目录：列表、旧键迁移、立即执行到新会话');
await withHome(async (home) => {
  seedState(home, {
    version: 1,
    targets: { ['undefined|schedule-v2']: 'new' },
    runs: [{
      key: 'undefined|schedule-v2',
      id: 'schedule-v2',
      title: '旧运行记录',
      at: '2026-12-20T10:00:00.000Z',
      runSessionId: 'session-old',
      fallback: false,
      manual: false,
    }],
  });
  const catalog = [v2task('schedule-v2')];
  const before = { scheduledAt: catalog[0].scheduledAt, status: catalog[0].status };
  const { ctx, controller, routes, flushes } = makeHost(catalog);
  apply(ctx);

  let state = await callRoute(routes, STATE_PATH);
  const task = state.json.tasks[0];
  check('列表读到真实会话 id', task?.sessionId === SESSION, JSON.stringify(task));
  check('规范键为 sessionId|id', task?.key === SESSION + '|schedule-v2', task?.key);
  check('旧键下已选的「新会话」保留', task?.target === 'new', JSON.stringify(task));
  check('旧运行记录迁移到规范键', task?.lastRun?.runSessionId === 'session-old' &&
    task?.lastRun?.key === SESSION + '|schedule-v2' && task?.lastRun?.sessionId === SESSION,
    JSON.stringify(task?.lastRun));
  let persisted = readState(home);
  check('落盘已迁回规范键并移除 undefined 键',
    persisted.targets[SESSION + '|schedule-v2'] === 'new' &&
    persisted.targets['undefined|schedule-v2'] === undefined,
    JSON.stringify(persisted.targets));
  check('落盘运行记录也迁回规范键',
    persisted.runs[0]?.key === SESSION + '|schedule-v2' && persisted.runs[0]?.sessionId === SESSION,
    JSON.stringify(persisted.runs));

  const response = await callRoute(
    routes,
    RUN_PATH,
    RUN_PATH + '?sessionId=' + encodeURIComponent(task.sessionId) + '&id=schedule-v2',
  );
  check('立即执行成功（不再报任务不存在）', response.json.run?.ok === true, JSON.stringify(response.json.run));
  check('落点是刚新建的会话', response.json.run?.sessionId === 'session-new-1', JSON.stringify(response.json.run));
  check('确实只新建了一个会话', controller.created.length === 1, 'created=' + controller.created.length);
  check('新会话继承 cwd/preset',
    controller.created[0]?.request?.cwd === 'C:\\workspace\\demo' &&
    controller.created[0]?.request?.agentPreset === 'standard',
    JSON.stringify(controller.created[0]?.request));
  check('prompt 发往新会话', controller.prompts[0]?.sessionId === 'session-new-1',
    JSON.stringify(controller.prompts.map((item) => item.sessionId)));
  check('prompt 标明手动执行', JSON.stringify(controller.prompts[0]?.content).includes('MANUAL RUN'));
  check('flush 了新会话', flushes.length === 1);
  check('定时计划未被改动', catalog[0].scheduledAt === before.scheduledAt && catalog[0].status === before.status);

  state = await callRoute(routes, STATE_PATH);
  check('运行记录指向新会话且标手动',
    state.json.tasks[0]?.lastRun?.runSessionId === 'session-new-1' &&
    state.json.tasks[0]?.lastRun?.manual === true,
    JSON.stringify(state.json.tasks[0]?.lastRun));
  persisted = readState(home);
  check('新运行记录落盘在规范键下',
    persisted.runs[0]?.key === SESSION + '|schedule-v2' && persisted.runs[0]?.manual === true,
    JSON.stringify(persisted.runs[0]));
});

console.log('2 — v2 目录：定时到点仍能按 target.sessionId 识别并改投新会话');
await withHome(async (home) => {
  seedState(home, {
    version: 1,
    targets: { ['undefined|schedule-due']: 'new' },
    runs: [],
  });
  const catalog = [v2task('schedule-due', {
    scheduledAt: new Date(Date.now() - 60_000).toISOString(),
  })];
  const { ctx, controller, routes } = makeHost(catalog);
  apply(ctx);

  // 不先调用 state 路由，直接模拟官方定时投递，验证 planRedirect 自己完成迁移。
  const resolved = await controller.resolveAgent(SESSION);
  check('到点任务改投新会话', controller.created.length === 1 &&
    resolved.agent.sessionId === 'session-new-1', JSON.stringify(resolved));
  check('新会话标题带任务名', String(controller.renamed[0]?.title).includes('任务schedule-due'),
    JSON.stringify(controller.renamed));

  const persisted = readState(home);
  check('定时路径也把旧键迁回规范键',
    persisted.targets[SESSION + '|schedule-due'] === 'new' &&
    persisted.targets['undefined|schedule-due'] === undefined,
    JSON.stringify(persisted.targets));
  const state = await callRoute(routes, STATE_PATH);
  check('运行记录落在规范键并指向新会话',
    state.json.tasks[0]?.lastRun?.runSessionId === 'session-new-1' &&
    state.json.tasks[0]?.lastRun?.key === SESSION + '|schedule-due',
    JSON.stringify(state.json.tasks[0]?.lastRun));
});

console.log('3 — v2 new_once：首次投递前用保留的 target.sessionId，仍可设置与立即执行');
await withHome(async (home) => {
  const catalog = [v2task('schedule-once', {
    kind: 'at',
    rrule: undefined,
    target: { kind: 'new_once', sessionId: 'session-reserved', create: { cwd: 'C:\\workspace\\demo' } },
  })];
  const { ctx, controller, routes } = makeHost(catalog);
  apply(ctx);

  const state = await callRoute(routes, STATE_PATH);
  check('new_once 暴露保留的 sessionId', state.json.tasks[0]?.sessionId === 'session-reserved',
    JSON.stringify(state.json.tasks[0]));
  const set = await callRoute(
    routes,
    SET_PATH,
    SET_PATH + '?sessionId=session-reserved&id=schedule-once&target=new',
  );
  check('能给 new_once 任务设置新会话', set.json.tasks[0]?.target === 'new', JSON.stringify(set.json.tasks[0]));

  const response = await callRoute(
    routes,
    RUN_PATH,
    RUN_PATH + '?sessionId=session-reserved&id=schedule-once',
  );
  check('new_once 任务立即执行到新会话', response.json.run?.ok === true &&
    response.json.run?.sessionId === 'session-new-1', JSON.stringify(response.json.run));
  check('prompt 确实发往新会话', controller.prompts[0]?.sessionId === 'session-new-1');
});

console.log('4 — 旧页面仍发送 sessionId=undefined 时，立即执行也能按任务 id 找到并成功');
await withHome(async (home) => {
  seedState(home, {
    version: 1,
    targets: { ['undefined|schedule-old-client']: 'new' },
    runs: [],
  });
  const { ctx, controller, routes } = makeHost([v2task('schedule-old-client')]);
  apply(ctx);
  const response = await callRoute(
    routes,
    RUN_PATH,
    RUN_PATH + '?sessionId=undefined&id=schedule-old-client',
  );
  check('旧页面立即执行成功', response.json.run?.ok === true &&
    response.json.run?.sessionId === 'session-new-1', JSON.stringify(response.json.run));
  check('仍按新会话模式执行', controller.created.length === 1 &&
    controller.prompts[0]?.sessionId === 'session-new-1');
  const persisted = readState(home);
  check('请求后状态键已规范并保留 new',
    persisted.targets[SESSION + '|schedule-old-client'] === 'new' &&
    persisted.targets['undefined|schedule-old-client'] === undefined,
    JSON.stringify(persisted.targets));
});

if (failures.length > 0) {
  console.error('\n' + failures.length + ' 项失败：');
  for (const failure of failures) console.error(' - ' + failure);
  process.exitCode = 1;
} else {
  console.log('\n全部通过。');
}
