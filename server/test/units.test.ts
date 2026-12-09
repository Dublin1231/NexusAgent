import test from 'node:test';
import assert from 'node:assert/strict';
import { SlotService, SlotCancelledError, SlotTimeoutError } from '../services/slotService';
import { budgetLevel, localDateOf } from '../services/budgetService';
import { RunEventValidator } from '../agents/runEventValidator';
import { FakeAgentAdapter } from '../agents/fakeAgentAdapter';
import { redactText } from '../events/stateEvents';
import { createSecretStore } from '../services/secretStore';
import { canVerifyEvidence } from '../services/stateMachines';

const ev = (sequence: number, type: string, payload: Record<string, unknown> = {}) => ({ sequence, type, payload, at: 't' });

// ---------------------------------------------------------------- 并发槽位（假任务）
test('槽位：上限 2，超出排队；释放后按优先级放行，同优先级先到先得', async () => {
  const slots = new SlotService(() => 2);
  const order: string[] = [];
  const a = await slots.acquire('a');
  const b = await slots.acquire('b');
  const pending = [
    slots.acquire('low', { priority: 0 }).then((l) => (order.push('low'), l)),
    slots.acquire('high', { priority: 5 }).then((l) => (order.push('high'), l)),
    slots.acquire('low2', { priority: 0 }).then((l) => (order.push('low2'), l)),
  ];
  assert.equal(slots.activeCount, 2);
  assert.deepEqual(slots.queuedIds, ['high', 'low', 'low2']);
  a.release();
  a.release(); // 重复释放无副作用
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(order, ['high']);
  b.release();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(order, ['high', 'low']);
  const leases = await Promise.all(pending.slice(0, 2));
  leases.forEach((l) => l.release());
  (await pending[2]).release();
  assert.deepEqual(order, ['high', 'low', 'low2']);
  assert.equal(slots.activeCount, 0);
});

test('槽位：排队可取消、可超时；上限读取实时设置', async () => {
  let limit = 1;
  const slots = new SlotService(() => limit);
  const first = await slots.acquire('x');
  const cancelled = slots.acquire('c');
  assert.equal(slots.cancel('c'), true);
  await assert.rejects(cancelled, SlotCancelledError);
  assert.equal(slots.cancel('x'), false, '已在运行的不能通过取消排队释放');
  await assert.rejects(slots.acquire('t', { timeoutMs: 20 }), SlotTimeoutError);
  await assert.rejects(slots.acquire('x'), /重复申请/);
  limit = 3;
  const [y, z] = await Promise.all([slots.acquire('y'), (slots.pump(), slots.acquire('z'))]);
  assert.equal(slots.activeCount, 3);
  [first, y, z].forEach((l) => l.release());
});

test('槽位：promote 把排队项移到队首；不在队列或已在运行时返回 false', async () => {
  const slots = new SlotService(() => 1);
  const running = await slots.acquire('running');
  const order: string[] = [];
  const queued = ['low', 'mid', 'high'].map((id) => slots.acquire(id).then((l) => (order.push(id), l)));
  assert.deepEqual(slots.queuedIds, ['low', 'mid', 'high']);
  assert.equal(slots.promote('high'), true);
  assert.deepEqual(slots.queuedIds, ['high', 'low', 'mid']);
  assert.equal(slots.promote('high'), true, '已在队首仍返回 true');
  assert.deepEqual(slots.queuedIds, ['high', 'low', 'mid']);
  assert.equal(slots.promote('missing'), false);
  assert.equal(slots.promote('running'), false, '已在运行时不在队列里');
  running.release();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(order, ['high']);
  const high = await queued[2];
  high.release();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(order, ['high', 'low']);
  const low = await queued[0];
  low.release();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(order, ['high', 'low', 'mid']);
  const mid = await queued[1];
  mid.release();
});

test('槽位：queuePosition 返回排队中的 1-based 排位，运行中/未知返回 null', async () => {
  const slots = new SlotService(() => 1);
  const running = await slots.acquire('running');
  const a = slots.acquire('a');
  const b = slots.acquire('b');
  const aRejected = assert.rejects(a, SlotCancelledError);
  const bRejected = assert.rejects(b, SlotCancelledError);
  assert.equal(slots.queuePosition('running'), null);
  assert.equal(slots.queuePosition('a'), 1);
  assert.equal(slots.queuePosition('b'), 2);
  assert.equal(slots.queuePosition('missing'), null);
  slots.cancel('a');
  await aRejected;
  assert.equal(slots.queuePosition('b'), 1);
  slots.cancel('b');
  await bRejected;
  running.release();
  assert.equal(slots.queuePosition('running'), null);
});

test('槽位：超时移除后，排在后面的运行收到新排位', async () => {
  const slots = new SlotService(() => 1);
  const changes: Array<Array<{ id: string; queuePosition: number }>> = [];
  slots.onQueueChange((c) => changes.push(c));
  const running = await slots.acquire('a');
  const b = slots.acquire('b');
  const timed = slots.acquire('t', { timeoutMs: 20 });
  const late = slots.acquire('c');
  const bRejected = assert.rejects(b, SlotCancelledError);
  const lateRejected = assert.rejects(late, SlotCancelledError);
  await assert.rejects(timed, SlotTimeoutError);
  assert.deepEqual(changes.at(-1), [{ id: 'c', queuePosition: 2 }]);
  slots.cancel('b');
  slots.cancel('c');
  await bRejected;
  await lateRejected;
  running.release();
});

// ---------------------------------------------------------------- 预算
test('预算：未设置不拦截；80% 预警；100% 暂停', () => {
  assert.deepEqual(budgetLevel(999, null), { level: 'unset', ratio: null });
  assert.equal(budgetLevel(7.9, 10).level, 'ok');
  assert.equal(budgetLevel(8, 10).level, 'warning');
  assert.equal(budgetLevel(10, 10).level, 'paused');
  assert.equal(budgetLevel(1, 0).level, 'unset');
});

test('预算：每日按本机时区切日', () => {
  const d = new Date('2026-11-24T17:30:00.000Z');
  assert.equal(localDateOf(d, 'Asia/Taipei'), '2026-11-25');
  assert.equal(localDateOf(d, 'UTC'), '2026-11-24');
});

// ---------------------------------------------------------------- 事件校验
test('事件校验：序号严格递增、只有一个结束事件、未知事件只记诊断、退出码非 0 不算成功', () => {
  const v = new RunEventValidator();
  assert.equal(v.accept(ev(1, 'turn.status', { status: 'started' })).kind, 'accept');
  assert.equal(v.accept(ev(1, 'item.completed')).kind, 'reject', '重复序号');
  assert.equal(v.accept(ev(0, 'item.completed')).kind, 'reject', '回退序号');
  assert.equal(v.accept(ev(3, 'mystery.event')).kind, 'diagnostic');
  const end = v.accept(ev(4, 'turn.status', { status: 'completed', exitCode: 2 }));
  assert.equal(end.kind, 'accept');
  assert.equal(end.kind === 'accept' && end.terminal?.succeeded, false);
  assert.equal(v.accept(ev(5, 'turn.status', { status: 'completed', exitCode: 0 })).kind, 'reject', '第二个结束事件');

  const v2 = new RunEventValidator();
  const noExit = v2.accept(ev(1, 'turn.status', { status: 'completed' }));
  assert.equal(noExit.kind === 'accept' && noExit.terminal?.succeeded, false, '缺退出码不算成功');
});

test('FakeAgentAdapter：确定性序列；Session 事件流只能消费一次；不支持 steer', async () => {
  const noopHooks = { onPermissionRequest: async () => ({ behavior: 'deny' as const, message: 'test' }) };
  const run = async () => {
    const a = new FakeAgentAdapter({ clock: () => 'T' });
    const session = await a.createSession({
      task: { taskId: 't1', goalId: 'g', prompt: 'p', workdir: '', permission: '只读' },
      env: {},
      hooks: noopHooks,
    });
    const out = [];
    for await (const e of session.events()) out.push(e);
    await assert.rejects(async () => {
      for await (const _ of session.events()) {
        // single-use session stream
      }
    }, /只能消费一次/);
    await assert.rejects(session.steer('x'), /不支持/);
    return out;
  };
  const [x, y] = [await run(), await run()];
  assert.deepEqual(x, y);
  assert.deepEqual(x.map((e) => e.type), ['turn.status', 'item.text.delta', 'item.completed', 'artifact.created', 'evidence.created', 'turn.status']);
});

// ---------------------------------------------------------------- 脱敏 / 密钥 / 存证状态机
test('文本脱敏：sk- 密钥、Bearer、key=value 都替换为占位符', () => {
  const out = redactText('a sk-abcdefghijklmnop b\nAuthorization: Bearer abc.def\napi_key=xyz123 token: "t0k"');
  assert.ok(!/abcdefghijklmnop|abc\.def|xyz123|t0k/.test(out), out);
});

test('密钥加密：可解密、密文不含明文、每次密文不同', () => {
  const s = createSecretStore(null);
  const plain = 'sk-test-PLACEHOLDER-0000';
  const c1 = s.encrypt(plain);
  assert.ok(!c1.includes(plain));
  assert.notEqual(c1, s.encrypt(plain));
  assert.equal(s.decrypt(c1), plain);
});

test('存证状态机：已核验为终态，存证缺失只能先补登', () => {
  assert.equal(canVerifyEvidence('存证中', '已核验'), true);
  assert.equal(canVerifyEvidence('已核验', '驳回'), false);
  assert.equal(canVerifyEvidence('存证缺失', '已核验'), false);
  assert.equal(canVerifyEvidence('存证缺失', '待归档'), true);
});
