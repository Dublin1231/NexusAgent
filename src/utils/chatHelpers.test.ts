import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldBlockEnterSend,
  evaluateScrollPosition,
  computeOuterRadius,
  resolveSplitRatio,
  formatMiddleEllipsis,
  segmentStreamingText,
} from './chatHelpers';
import {
  validateSendMessageReq,
  validateCreateTaskReq,
  validateVerifyEvidenceReq,
  validateApprovalDecisionReq,
  validateCreateAgentReq,
  okResponse,
  failResponse,
  ApiStatusCode,
} from '../shared/apiContracts';

test('IME composition guard: blocks Enter when isComposing or keyCode 229 or within 500ms after composition end', () => {
  const now = 10000;
  // 1. Active composition
  assert.equal(shouldBlockEnterSend({ isComposing: true, keyCode: 13 }, 0, now), true);
  // 2. keyCode 229 (Chinese IME selection in progress)
  assert.equal(shouldBlockEnterSend({ isComposing: false, keyCode: 229 }, 0, now), true);
  // 3. Within 500ms after compositionend (e.g., 320ms ago)
  assert.equal(shouldBlockEnterSend({ isComposing: false, keyCode: 13 }, now - 320, now), true);
  // 4. Exactly at 500ms boundary -> allowed
  assert.equal(shouldBlockEnterSend({ isComposing: false, keyCode: 13 }, now - 500, now), false);
  // 5. Normal Enter with no recent composition -> allowed
  assert.equal(shouldBlockEnterSend({ isComposing: false, keyCode: 13 }, 0, now), false);
  // 6. Shift+Enter -> blocked (inserts newline instead of sending)
  assert.equal(shouldBlockEnterSend({ isComposing: false, keyCode: 13, shiftKey: true }, 0, now), true);
});

test('Smart scroll position evaluation: 40px auto-follow and 120px jump-to-latest thresholds', () => {
  // Distance to bottom = 1000 - 570 - 400 = 30px (<= 40px -> auto-follow, no jump button)
  const nearBottom = evaluateScrollPosition(570, 1000, 400);
  assert.equal(nearBottom.distanceToBottom, 30);
  assert.equal(nearBottom.isNearBottom, true);
  assert.equal(nearBottom.showJumpToLatest, false);

  // Distance to bottom = 1000 - 520 - 400 = 80px (> 40px and <= 120px -> neither auto-follow nor jump button)
  const middleZone = evaluateScrollPosition(520, 1000, 400);
  assert.equal(middleZone.distanceToBottom, 80);
  assert.equal(middleZone.isNearBottom, false);
  assert.equal(middleZone.showJumpToLatest, false);

  // Distance to bottom = 1000 - 400 - 400 = 200px (> 120px -> show jump button)
  const farUp = evaluateScrollPosition(400, 1000, 400);
  assert.equal(farUp.distanceToBottom, 200);
  assert.equal(farUp.isNearBottom, false);
  assert.equal(farUp.showJumpToLatest, true);
});

test('Outer radius equals inner radius plus padding', () => {
  assert.equal(computeOuterRadius(8, 4), 12);
  assert.equal(computeOuterRadius(10, 4), 14);
});

test('Split pane ratio resolution: collapses right pane when left > 82%', () => {
  const normal = resolveSplitRatio(58.4);
  assert.equal(normal.shouldCollapseRight, false);
  assert.equal(normal.leftPercent, 58.4);

  const collapsed = resolveSplitRatio(83.2);
  assert.equal(collapsed.shouldCollapseRight, true);
  assert.equal(collapsed.leftPercent, 100);
});

test('Middle ellipsis filename formatting preserves full extension', () => {
  const shortFile = formatMiddleEllipsis('ChatPanel.tsx', 24);
  assert.equal(shortFile.isTruncated, false);
  assert.equal(shortFile.display, 'ChatPanel.tsx');

  const longFile = formatMiddleEllipsis('enterprise_multi_agent_architecture_specification_v2.4.0.md', 26);
  assert.equal(longFile.isTruncated, true);
  assert.equal(longFile.display.endsWith('.md'), true);
  assert.equal(longFile.display.includes('...'), true);
});

test('Streaming text segmentation caps maximum animated segments for long text performance', () => {
  const longText = '智能体流式输出性能测试 '.repeat(40);
  const segments = segmentStreamingText(longText, 50);
  assert.equal(segments.length, 50);
  assert.equal(segments.join(''), longText);
});

test('Declarative API boundary validators validate and normalize payloads cleanly', () => {
  const validMsg = validateSendMessageReq({
    conversationId: 'conv-1',
    content: '  测试架构评审  ',
    modelName: 'GPT-4o',
    mode: 'multi',
  });
  assert.equal(validMsg.ok, true);
  if (validMsg.ok) {
    assert.equal(validMsg.value.content, '测试架构评审');
    assert.equal(validMsg.value.mode, 'multi');
  }

  const invalidMsg = validateSendMessageReq({ conversationId: '', content: '   ' });
  assert.equal(invalidMsg.ok, false);
  if (!invalidMsg.ok) {
    assert.equal(invalidMsg.errors.length, 2);
  }

  const validTask = validateCreateTaskReq({
    title: '新增接口契约回归测试',
    branch: 'feat/api-contract',
  });
  assert.equal(validTask.ok, true);

  const invalidBranchTask = validateCreateTaskReq({
    title: 'A',
    branch: 'invalid branch space!',
  });
  assert.equal(invalidBranchTask.ok, false);

  const validEvidence = validateVerifyEvidenceReq({ fileId: 'ev-1', status: '已核验' });
  assert.equal(validEvidence.ok, true);

  const validApproval = validateApprovalDecisionReq({ approvalId: 'app-1', decision: '已批准' });
  assert.equal(validApproval.ok, true);

  const validAgent = validateCreateAgentReq({
    name: 'code-auditor',
    runtime: 'Codex',
    model: 'GPT-4o',
  });
  assert.equal(validAgent.ok, true);

  const envelope = okResponse({ status: 'ready' });
  assert.equal(envelope.code, ApiStatusCode.OK);
  assert.equal(envelope.data.status, 'ready');

  const errEnvelope = failResponse(ApiStatusCode.VALIDATION_FAILED, '参数校验未通过');
  assert.equal(errEnvelope.code, ApiStatusCode.VALIDATION_FAILED);
});
