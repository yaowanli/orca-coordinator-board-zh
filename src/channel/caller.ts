// Who is calling the channel, from what the CLI says and what Orca reports now.
import type { SessionId, World } from '../orca'
import type { CallerClaim } from './protocol'
import { tokenMatches } from './hook'

/** terminal: proven by the launch token. chat: a chat's own word, enough only for report. */
export type Caller = { sessionId: SessionId; via: 'terminal' | 'chat' }

export function identifyCaller(claim: CallerClaim, secret: string, world: World): Caller | { denied: string } {
  if (claim.terminal && claim.token) {
    if (!tokenMatches(secret, claim.terminal, claim.token)) return { denied: '此终端的看板令牌不匹配。请在看板启动的智能体终端中运行。' }
    // After /clear a terminal reports a new session; the latest one is the caller.
    const session = [...world.sessions.values()].filter((s) => s.handle === claim.terminal).sort((a, b) => b.updatedAt - a.updatedAt)[0]
    return session ? { sessionId: session.id, via: 'terminal' } : { denied: '尚未在 Orca 中找到此终端的会话。请在首次响应后重新运行。' }
  }
  if (claim.session) {
    const session = world.sessions.get(claim.session as SessionId)
    if (session?.surface === 'chat') return { sessionId: session.id, via: 'chat' }
  }
  return { denied: '无法确认调用方会话。请在看板启动的智能体终端中运行。' }
}
