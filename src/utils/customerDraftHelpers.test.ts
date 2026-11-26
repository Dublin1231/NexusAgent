import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CUSTOMER_REPLY_GUIDE_TEXT,
  detectSensitiveReplyTerms,
  extractCustomerMessage,
  generateCustomerReplyDraft,
  isCustomerReplyPrompt,
} from './customerDraftHelpers';

test('detectSensitiveReplyTerms flags refund, compensation, legal, and escalation terms', () => {
  const hit = detectSensitiveReplyTerms('订单超时三天了，我要全额退款，否则投诉升级并走法律途径赔偿！');
  assert.equal(hit.hasSensitive, true);
  assert.ok(hit.matchedTerms.includes('退款'));
  assert.ok(hit.matchedTerms.includes('投诉升级'));
  assert.ok(hit.matchedTerms.includes('法律'));
  assert.ok(hit.matchedTerms.includes('赔偿'));

  const clean = detectSensitiveReplyTerms('请问一下企业版发票一般多久开具？');
  assert.equal(clean.hasSensitive, false);
  assert.deepEqual(clean.matchedTerms, []);
});

test('isCustomerReplyPrompt and extractCustomerMessage parse Start Page customer reply prompts', () => {
  const prompt = `${CUSTOMER_REPLY_GUIDE_TEXT}：\n您好，我们的 API 额度快用完了怎么扩容？`;
  assert.equal(isCustomerReplyPrompt(prompt), true);
  assert.equal(
    extractCustomerMessage(prompt),
    '您好，我们的 API 额度快用完了怎么扩容？'
  );
  assert.equal(isCustomerReplyPrompt('重构支付模块并补测试'), false);
});

test('generateCustomerReplyDraft flags sensitiveMatches when sensitive keywords appear and always returns references', () => {
  const sensitiveDraft = generateCustomerReplyDraft(
    `${CUSTOMER_REPLY_GUIDE_TEXT}：\n服务宕机导致损失，请尽快退款并赔偿。`
  );
  assert.ok(sensitiveDraft.sensitiveMatches.includes('退款'));
  assert.ok(sensitiveDraft.sensitiveMatches.includes('赔偿'));
  assert.ok(sensitiveDraft.references.length >= 2);
  assert.equal(sensitiveDraft.status, 'ready');

  const normalDraft = generateCustomerReplyDraft(
    `${CUSTOMER_REPLY_GUIDE_TEXT}：\n请问下周版本什么时候更新？`
  );
  assert.equal(normalDraft.sensitiveMatches.length, 0);
  assert.ok(normalDraft.draftText.includes('您好'));
  assert.ok(normalDraft.references.length >= 2);
});
