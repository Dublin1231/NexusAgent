import { CustomerReplyDraftData } from '../types/platform';

export const CUSTOMER_REPLY_CHIP_TITLE = '起草客户回复';
export const CUSTOMER_REPLY_GUIDE_TEXT = '把客户的消息贴在这里，我来起草回复';

/**
 * 敏感词表（纯规则检测，非 AI 调用）：命中任意词条时在草稿卡展示「建议人工确认」标签
 */
export const SENSITIVE_REPLY_KEYWORDS: readonly string[] = [
  '退款',
  '赔偿',
  '法律',
  '投诉升级',
  '起诉',
  '律师',
  '违约金',
  '监管投诉',
  '全额退费',
];

export interface SensitiveCheckResult {
  hasSensitive: boolean;
  matchedTerms: string[];
}

export function detectSensitiveReplyTerms(text: string): SensitiveCheckResult {
  const source = (text || '').trim();
  if (!source) {
    return { hasSensitive: false, matchedTerms: [] };
  }
  const matchedTerms = SENSITIVE_REPLY_KEYWORDS.filter((kw) => source.includes(kw));
  return {
    hasSensitive: matchedTerms.length > 0,
    matchedTerms,
  };
}

export function isCustomerReplyPrompt(prompt: string): boolean {
  const trimmed = (prompt || '').trim();
  if (!trimmed) return false;
  return (
    trimmed.includes(CUSTOMER_REPLY_GUIDE_TEXT) ||
    trimmed.startsWith('起草客户回复') ||
    trimmed.startsWith('客户消息：') ||
    trimmed.startsWith('客户消息:') ||
    /帮我(起草|写|拟).*?(客户|客服|售后).*?回复/.test(trimmed)
  );
}

export function extractCustomerMessage(rawPrompt: string): string {
  const trimmed = (rawPrompt || '').trim();
  const stripped = trimmed
    .replace(CUSTOMER_REPLY_GUIDE_TEXT, '')
    .replace(/^[:：\-\s\n]+/, '')
    .replace(/^客户消息[:：]\s*/, '')
    .trim();
  return stripped || trimmed;
}

/**
 * 演示阶段规则生成客服回复草稿（纯函数，不调用真实邮箱/IM，永不自动发送）
 */
export function generateCustomerReplyDraft(rawPrompt: string): CustomerReplyDraftData {
  const customerMessage = extractCustomerMessage(rawPrompt);
  const inputSensitive = detectSensitiveReplyTerms(customerMessage);
  const hasBillingOrRefund =
    customerMessage.includes('退款') ||
    customerMessage.includes('退费') ||
    customerMessage.includes('扣费') ||
    customerMessage.includes('账单') ||
    customerMessage.includes('赔偿');
  const hasLegalOrEscalation =
    customerMessage.includes('法律') ||
    customerMessage.includes('起诉') ||
    customerMessage.includes('律师') ||
    customerMessage.includes('投诉升级');

  const lines: string[] = ['您好，感谢您的反馈，给您带来的不便我们深表歉意。', ''];

  if (hasLegalOrEscalation) {
    lines.push(
      '关于您提到的投诉升级及法律合规诉求，我们高度重视，已第一时间记录您的订单与沟通详情，并将协助提交至专员团队进行人工复核与正式跟进。'
    );
  } else if (hasBillingOrRefund) {
    lines.push(
      '关于您咨询的费用与退款/赔偿事宜，我们已核对服务记录。根据现行售后政策，在确认订单状态与使用情况后，我们将在 1-3 个工作日内为您办理相应核查与处理，并同步处理进度。'
    );
  } else {
    lines.push(
      `针对您反馈的情况（「${customerMessage.slice(0, 48)}${
        customerMessage.length > 48 ? '…' : ''
      }」），我们已完成初步核查。您可先确认当前账号与操作时间点，如仍有异常，我们将在 2 小时内为您提供进一步排查方案。`
    );
  }

  lines.push('');
  lines.push('如需补充订单号或截图，欢迎随时回复，我们会持续跟进直至问题解决。');

  const draftText = lines.join('\n');
  const combinedSensitive = Array.from(
    new Set([
      ...inputSensitive.matchedTerms,
      ...detectSensitiveReplyTerms(draftText).matchedTerms,
    ])
  );

  const references = hasLegalOrEscalation
    ? [
        {
          title: '客户投诉分级与升级响应规范（演示资料 §4.2）',
          snippet: '涉及法律、投诉升级或监管表述的客户消息，须生成书面记录并由负责人人工复核后再对外沟通。',
        },
        {
          title: '售后沟通语气与时效准则（演示资料 §1.3）',
          snippet: '首次回复须先致歉并明确跟进时效，不在未经核实前做出超出权限的口头承诺。',
        },
      ]
    : hasBillingOrRefund
    ? [
        {
          title: '退款与账单异常处理 SOP（演示资料 §3.1）',
          snippet: '核实订单状态后 1-3 个工作日内反馈审核结果；涉及赔偿或全额退费需人工确认后发出。',
        },
        {
          title: '标准客服回复模板库（演示资料 #CS-104）',
          snippet: '保持克制礼貌，明确告知核查时间节点与所需补充材料。',
        },
      ]
    : [
        {
          title: '日常工单首次响应规范（演示资料 §2.1）',
          snippet: '先复述客户核心问题，给出明确的排查时间预期（2 小时内）并引导补充必要上下文。',
        },
        {
          title: '标准客服回复模板库（演示资料 #CS-101）',
          snippet: '避免技术黑话，结论先行、步骤清晰。',
        },
      ];

  return {
    id: `draft-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    customerMessage,
    draftText,
    references,
    sensitiveMatches: combinedSensitive,
    status: 'ready',
  };
}
