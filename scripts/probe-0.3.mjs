/**
 * 探针：在 **dsh 0.3.0-rc.1 的运行时契约** 上加载构建产物，验证插件真正依赖的接口面。
 *
 * 本机 dsh 仍是 0.2.x，无法用真实宿主验证 0.3；因此这里用 0.3.0-rc.1 同版本的
 * `@deepseek-ai/cordis`（4.2.0）搭一个最小宿主，把 `ctx.systemPrompt` 与 `ctx.llm`
 * 换成记录型假服务，然后：
 *
 *   1. 用真实 `ctx.plugin()` 加载 `lib/index.min.js`（含 `Config` 校验、`inject` 解析、
 *      `ctx.effect` 与 `ctx.on({ global: true })` 注册）；
 *   2. 检查段落/上下文的 0.3 生命周期字段（`retirement` / `replacement` / `required`）；
 *   3. 走一次真实的 `llm/stream` waterfall，确认翻译请求带声明的 `purpose`，且
 *      WeakSet 防递归在「llm.stream 内部再进 waterfall」的官方路径上仍然成立。
 *
 * 运行：node scripts/probe-0.3.mjs（先 pnpm run build）
 */

import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import plugin from '../lib/index.min.js'

const PLUGIN_NAME = 'dsh-chinese-thinking'

/** 0.3.0-rc.1 中 SYSTEM_PROMPT 的 `DEPLOYMENT_PERSONA_SUFFIX` 排序值（插件默认顺序 +50 的依据）。 */
const PERSONA_SUFFIX_ORDER = 10200

function createHost(partial) {
    const ctx = new Context()
    const state = {
        sections: [],
        contexts: [],
        disposals: 0,
        llmCalls: [],
        recurseGuard: 0,
    }

    ctx.provide('systemPrompt', {
        section(section) {
            state.sections.push(section)
            return () => { state.disposals++ }
        },
        context(context) {
            state.contexts.push(context)
            return () => { state.disposals++ }
        },
        getSectionOrder(name) {
            return name === 'DEPLOYMENT_PERSONA_SUFFIX' ? PERSONA_SUFFIX_ORDER : 0
        },
    })

    ctx.provide('llm', {
        async resolveModelInfo(provider, model) {
            return {
                provider,
                id: model,
                name: model,
                reasoning: { efforts: [{ id: 'off', name: 'Off' }] },
            }
        },
        async *stream(request) {
            state.llmCalls.push(request)
            if (process.env.PROBE_DEBUG) {
                console.log(`    [llm.stream] #${state.llmCalls.length} purpose=${String(request.purpose)} system=${JSON.stringify(request.system?.slice(0, 24))} user=${JSON.stringify(request.messages?.[0]?.content?.[0]?.text?.slice(0, 32))}`)
            }
            // 模拟 LlmRuntime.stream()：真实宿主把**同一个** options 对象交给 llm/stream waterfall。
            // 若插件的 WeakSet 防递归失效，这里会再次触发它自己的监听器，调用次数立刻大于 1。
            state.recurseGuard++
            if (state.recurseGuard > 4) throw new Error('recursive translation detected')
            yield* ctx.waterfall(this, 'llm/stream', request, () => translatedStream())
        },
    })

    const config = plugin.Config(partial)
    const fiber = ctx.plugin(plugin, config)
    return { ctx, state, fiber, config }
}

/** 假翻译模型：只吐中文文本块。 */
async function* translatedStream() {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: '让我检查仓库布局，再决定下一步。' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '让我检查仓库布局，再决定下一步。' } }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 8 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
}

/** 英文思考流：触发语言探测 -> 翻译路径。 */
async function* englishReasoning() {
    yield { type: 'block-start', index: 0, blockType: 'reasoning' }
    yield { type: 'reasoning-delta', index: 0, text: 'Let me check the repository layout and then decide what to do next. ' }
    yield { type: 'reasoning-delta', index: 0, text: 'The user asked for a Chinese rendering of this thinking.' }
    yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Let me check the repository layout and then decide what to do next. The user asked for a Chinese rendering of this thinking.' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
}

const chunks = []
async function consume(iterable) {
    chunks.length = 0
    for await (const chunk of iterable) chunks.push(chunk)
    return chunks
}

const results = []
async function check(label, fn) {
    await fn()
    results.push(label)
    console.log(`  ✓ ${label}`)
}

// ---- 场景 A：默认配置（提示词 + 快照提醒 + 只读监测）------------------------------
{
    console.log('场景 A：默认配置（promptEnabled/contextEnabled/translate=false）')
    const { ctx, state, config, fiber } = createHost({ enabled: true })
    await fiber

    await check('段落已注册，order 默认在 deployment:persona-suffix 之后', () => {
        assert.equal(state.sections.length, 1)
        assert.equal(state.sections[0].name, PLUGIN_NAME)
        assert.equal(state.sections[0].order, PERSONA_SUFFIX_ORDER + 50)
        // 0.3 的 PromptSection.text 仍是 string | ((context) => string)：插件用函数形式承载强化状态。
        const text = typeof state.sections[0].text === 'function' ? state.sections[0].text({}) : state.sections[0].text
        assert.equal(typeof text, 'string')
        assert.match(text, /Simplified Chinese/)
    })
    await check('段落带 0.3 的 retirement（非空字面量）与 replacement', () => {
        assert.equal(typeof state.sections[0].retirement, 'string')
        assert.ok(state.sections[0].retirement.trim().length > 0)
        assert.equal(typeof state.sections[0].replacement, 'string')
        assert.ok(state.sections[0].replacement.trim().length > 0)
    })
    await check('快照提醒已注册，默认不声明 required（尊重 includeRuntimeContext）', () => {
        assert.equal(state.contexts.length, 1)
        assert.equal(state.contexts[0].name, `${PLUGIN_NAME}:reminder`)
        assert.equal(state.contexts[0].order, 300)
        assert.equal(state.contexts[0].interpolate, false)
        assert.equal(state.contexts[0].required, undefined)
    })
    await check('默认配置不开启翻译（零额外模型请求）', () => {
        assert.equal(config.translate, false)
    })
    await check('只读监测不修改思考流、不发起模型调用', async () => {
        const options = { provider: 'p', model: 'm', messages: [] }
        await consume(ctx.waterfall({}, 'llm/stream', options, () => englishReasoning()))
        assert.equal(state.llmCalls.length, 0)
        const deltas = chunks.filter(chunk => chunk.type === 'reasoning-delta').map(chunk => chunk.text).join('')
        assert.match(deltas, /Let me check the repository layout/)
    })
    ctx.fiber?.dispose?.()
}

// ---- 场景 B：contextRequired=true -------------------------------------------------
{
    console.log('场景 B：contextRequired=true')
    const { ctx, state, fiber } = createHost({ contextRequired: true })
    await fiber
    await check('快照提醒声明 required: true（includeRuntimeContext: false 时仍保留）', () => {
        assert.equal(state.contexts[0].required, true)
    })
    ctx.fiber?.dispose?.()
}

// ---- 场景 C：translate=true -------------------------------------------------------
{
    console.log('场景 C：translate=true（辅助请求声明 purpose）')
    const { ctx, state, fiber } = createHost({ translate: true })
    await fiber

    const options = { provider: 'deepseek', model: 'deepseek-chat', messages: [] }
    await consume(ctx.waterfall({}, 'llm/stream', options, () => englishReasoning()))

    await check('翻译请求带声明的 purpose（首片立即翻译 + 块尾 flush，各一次）', () => {
        assert.ok(state.llmCalls.length >= 1)
        for (const request of state.llmCalls) {
            assert.equal(request.purpose, 'dsh-chinese-thinking:translate')
            assert.equal(request.temperature, 0)
            assert.equal(request.reasoningEffort, 'off')
        }
    })
    await check('翻译请求走宿主 waterfall 时不递归（WeakSet 在 0.3 的 stream 路径上仍生效）', () => {
        // 每个翻译请求恰好经过一次 waterfall：若 WeakSet 失效，监听器会把它再包一层并再次调用 stream()。
        assert.equal(state.recurseGuard, state.llmCalls.length)
    })
    await check('思考流被替换为中文译文，block-end 与累计译文一致', () => {
        const reasonText = chunks
            .filter(chunk => chunk.type === 'reasoning-delta')
            .map(chunk => chunk.text)
            .join('')
        assert.match(reasonText, /让我检查仓库布局/)
        const end = chunks.find(chunk => chunk.type === 'block-end')
        assert.equal(end.block.type, 'reasoning')
        assert.match(end.block.text, /让我检查仓库布局/)
    })
    ctx.fiber?.dispose?.()
}

console.log(`\n探针通过：${results.length} 项（cordis 4.2.0，dsh 0.3.0-rc.1 运行时契约）`)
