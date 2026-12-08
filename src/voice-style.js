/**
 * 语音风格指令——教模型「怎么写」。
 *
 * Qwen 的 instruction 实测会毁长文本的韵律（忽大忽小、语气跳变），所以默认不发；
 * 想加戏就靠正文里的官方英文标签，停顿则由 SSML 自动补。
 * 运行时只注入当前引擎那一份精简版，只在语音开着时进 system prompt。
 *
 * 完整版在 docs/voice-style-qwen.md。
 */

/** 各引擎的默认风格指令（TTS_STYLE 没配时用）。 */
export const DEFAULT_STYLE = {
    // Qwen 的 instruction 会让长文本的音量/韵律在中途跳变（同一段里忽大忽小），默认不发。
    // 想加就写一句，别写长：气声、语速很慢、贴着耳朵说话。
    qwen: '',
    openai: '自然、清晰，语速偏慢，带一点喘息。',
};

const QWEN_GUIDE = `## 语音表达规范（Qwen-Audio-TTS）

- **停顿系统会自动补**：按正常口语用句号、问号、省略号（嗯…… / 啊……）写就行，系统会通过 SSML 自动插入停顿和拖音，不要写「（停顿）」「（沉默两秒）」。
- **严禁中文括号写动作或语气**：（小声）（喘气）会被直接念出来，极其出戏；动作直接融进台词里说。
- **情绪与气息用官方英文方括号标签**（紧贴目标句前，一段放 2～5 个在转折处即可，文字模式会自动隐藏）：
  [whispers] 耳语 · [asmr] 贴耳感 · [sighing] 叹气 · [gasp] 吸气 · [laughing] 笑 · [giggles] 轻笑
  [crying] 哭腔 · [trembling] 发颤 · [very slowly] 慢速 · [very fast] 快速 · [excited] 兴奋 · [tired] 疲惫 · [mischievously] 坏笑 · [sarcastic] 调侃
- 不要自造上面清单以外的英文标签。`;

const OPENAI_GUIDE = `## 怎么给 OpenAI 兼容 TTS 写风格指令

标准 /audio/speech 没有风格参数：style 传过去也不会生效。
想让语气有变化只能靠标点和断句（逗号、句号、换行），以及选一个合适的 voice。`;

const GUIDES = { qwen: QWEN_GUIDE, openai: OPENAI_GUIDE };

/**
 * 返回该引擎的风格写法提示；未知引擎返回空串（不占 prompt）。
 * @param {string} engine
 */
export function buildVoiceStyleSection(engine) {
    return GUIDES[engine] ?? '';
}

/** 该引擎的默认风格指令。 */
export function defaultStyleFor(engine) {
    return DEFAULT_STYLE[engine] ?? '';
}


