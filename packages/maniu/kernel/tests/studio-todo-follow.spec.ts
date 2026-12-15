/**
 * 原型角色装配 todo_write 后的端到端跟随验证：真实 `@deepseek-ai/dsh-tool-todo`
 * 插件在内存 Session 上追加 `todo/write`，再由会话控制器的公开 `follow` 接口
 * 打开工作室同款帧流，确认该事件既在开场快照里，也作为增量事件送达。
 *
 * 这里不启动 Electron，也不碰模型或网络：工作室客户端消费的
 * `session/follow` 帧就由 SessionController 产生，断言直接落在这一层。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { MemorySessionDataService, prepareStoredSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { buildSessionHeader, SessionId, type Session } from '@deepseek-ai/dsh-session'
import type { SessionFollowFrame } from '@deepseek-ai/dsh-api-session-controller/types'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as ToolTodo from '@deepseek-ai/dsh-tool-todo'
import { createSessionTestRemote } from '../../../api/session-controller/tests/test-remote.ts'

/** 模型侧传入的整表待办。 */
type TodoInput = readonly { readonly content: string; readonly status: 'pending' | 'in_progress' | 'completed' }[]

/** 注册进工具面的真实 todo_write 定义，只取测试要调用的 execute。 */
interface TodoTool {
  execute(args: { todos: TodoInput }, exec: { agent: { session: Session } }): Promise<unknown>
}

const ownedContexts = new Set<Context>()
const ownedAborts = new Set<AbortController>()

afterEach(async () => {
  for (const abort of ownedAborts) abort.abort()
  ownedAborts.clear()
  await Promise.all([...ownedContexts].map(ctx => ctx.fiber.dispose()))
  ownedContexts.clear()
})

async function harness(): Promise<{ ctx: Context; session: Session; todo: TodoTool }> {
  const ctx = new Context()
  ownedContexts.add(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SessionProjectionRegistry)

  // tool-todo 只需要注册面；拿到真实工具定义后按模型的调用形状执行。
  let todo: TodoTool | undefined
  ctx.provide('tools', {
    register: (tool: TodoTool) => {
      todo = tool
      return () => {}
    },
  } as never)
  await ctx.plugin(
    { name: ToolTodo.name, inject: ToolTodo.inject, Config: ToolTodo.Config, apply: ToolTodo.apply },
    { allowParallelInProgress: false },
  )

  // 先建 Remote（其中安装会话控制器），再建 Session，保证投影与监听都已就绪。
  await createSessionTestRemote(ctx, {
    defaultModelSelection: () => ({ provider: 'p', model: 'm' }),
    cwd: '/tmp',
  })
  const session = prepareStoredSession(
    ctx,
    await ctx.sessionData.create(buildSessionHeader(SessionId('studio-todo-1'), { cwd: '/workspace', agentPreset: 'maniu-prototype' })),
    { mode: 'create' },
  )
  ctx.effect(function* () {
    yield ctx.sessions.enter(session)
    ctx.sessions.announce(session)
  }, 'studio-todo-follow.session')
  await ctx.agents.register({ id: session.id, session, status: 'idle', ctx } as Agent)
  if (todo === undefined) throw new Error('tool-todo 没有注册 todo_write')
  return { ctx, session, todo }
}

/** 读下一条帧；流意外结束即失败，避免测试空转。 */
async function nextFrame(
  iterator: AsyncIterator<SessionFollowFrame>,
): Promise<SessionFollowFrame> {
  const item = await iterator.next()
  if (item.done) throw new Error('session/follow 提前结束')
  return item.value
}

describe('原型角色的 todo_write 跟随帧', () => {
  it('会话产生 todo/write 事件，并同时出现在开场快照与增量帧中', async () => {
    const { ctx, session, todo } = await harness()
    const first: TodoInput = [
      { content: '读需求与设计系统', status: 'completed' },
      { content: '写首版原型', status: 'in_progress' },
      { content: '按反馈打磨', status: 'pending' },
    ]
    await todo.execute({ todos: first }, { agent: { session } })

    const written = session.snapshotEvents().filter(event => event.type === 'todo/write')
    expect(written).toHaveLength(1)
    expect(written[0]?.data).toEqual({ todos: first })

    const abort = new AbortController()
    ownedAborts.add(abort)
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'p', model: 'm' }),
      cwd: '/tmp',
    })
    const iterator = remote.follow({ address: { kind: 'session', sessionId: session.id } }, abort.signal)[Symbol.asyncIterator]()
    try {
      const opening = await nextFrame(iterator)
      if (opening.type !== 'snapshot') throw new Error('follow 没有以快照开场')
      const snapshotTodo = opening.records.filter(record => record.event.type === 'todo/write')
      expect(snapshotTodo).toHaveLength(1)
      expect(snapshotTodo[0]?.event.data).toEqual({ todos: first })

      // 第二写走增量路径：工作室就是这样在已有会话上收到新的清单。
      const second: TodoInput = [
        { content: '读需求与设计系统', status: 'completed' },
        { content: '写首版原型', status: 'completed' },
        { content: '按反馈打磨', status: 'in_progress' },
      ]
      await todo.execute({ todos: second }, { agent: { session } })
      const live = await nextFrame(iterator)
      if (live.type !== 'event') throw new Error(`增量帧不是事件：${live.type}`)
      expect(live.event.type).toBe('todo/write')
      expect(live.event.data).toEqual({ todos: second })
    } finally {
      abort.abort()
      await iterator.return?.()
    }
  })
})
