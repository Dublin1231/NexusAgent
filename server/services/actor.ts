import type { ActorType } from '../events/stateEvents';

export interface Actor {
  type: ActorType;
  id: string;
  name: string;
}

/**
 * OQ-05 / OQ-10：先按单用户本机处理。通过本机 token 鉴权的 HTTP 请求一律视为同一个 USER；
 * AGENT / SYSTEM 只能由服务端内部代码构造（如以后的适配器回调），不能从请求里声明。
 */
export const LOCAL_USER: Actor = { type: 'USER', id: 'local-user', name: '本机用户' };
