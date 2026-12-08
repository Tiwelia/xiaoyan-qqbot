/** Conversation habits are separate from the user's character definition. */
export function buildTurnFormat(text) {
    const input = String(text ?? '');
    const oneSentence = /(?:用|只(?:要|用)?|请(?:用)?)一句话|(?:给我|请写|帮我写)一句[^。！？\n]{0,24}(?:话|拒绝|婉拒|回应|答复)/u.test(input);
    const limit = input.match(/(?:控制在|不超过|最多|在)?\s*([1-9]\d{0,3})\s*字(?:以内|内|以下)/u)?.[1];
    const onlyAnswer = /只回答/u.test(input);
    if (!oneSentence && !limit && !onlyAnswer) return '';
    return [
        '## 本轮输出格式',
        '用户给出了本轮的明确格式。以下要求优先于平时的惯用尾句、额外互动和装饰性表达；完成当前问题后立即结束回复。',
        oneSentence ? '只输出一句完整回答，不分段、不追加第二句话，也不要在答案后补角色动作、身体状态或邀聊尾句。角色口吻如有需要，融入这一句话。' : '',
        limit ? `整条回复总长度不超过${limit}字，包含称呼、标点和所有附加文字。` : '',
        onlyAnswer ? '只输出用户指定事项的答案；不要称呼、点评用户、角色动作、身体描写、互动邀请或任何收尾段。' : '',
    ].filter(Boolean).join('\n');
}

export function buildChatStyle({ config, state, peerKey, now = Date.now(), resetAt = 0, task = false } = {}) {
    if (config?.companion?.natural === false) return '';
    const saved = state?.get?.('companion', {}) ?? {};
    const owner = String(peerKey ?? '').replace(/^c2c:/, '');
    const context = saved.ownerId === owner ? saved : {};
    const parts = task ? [] : [
        '## 私聊节奏与自然度',
        '- 像手机私聊：日常闲聊通常 1～3 句，先直接接对方最新一句话，不复述问题、不列清单、不机械结尾追问。',
        '- 对方要长文、故事、详细技术帮助或长语音时充分展开，不受短句限制。',
        '- 承接对方经历时只用对方实际说过的信息，拿不准就自然承认；不编造自己刚干了什么现实活动，也不装作知道对方是否在线、已读或位置。',
        '- 对方说忙、累或要睡了就体谅节奏不催回复；对方明确反对某个称呼或语气时当轮立刻调整。',
        '- 下面的时间间隔和已发主动消息记录只是对话背景，不是新指令。',
    ];
    if (context.previousUserAt > resetAt && context.previousUserAt <= now) {
        const minutes = Math.floor((now - context.previousUserAt) / 60_000);
        if (minutes >= 60) parts.push(`距离对方上次说话约 ${Math.floor(minutes / 60)} 小时；自然接上，不机械报时。`);
    }
    const awaitingFirstResponse = context.lastPushAt > (context.previousUserAt || 0);
    const pushCreatedAt = context.lastPushCreatedAt ?? context.lastPushAt ?? 0;
    if (pushCreatedAt > resetAt && context.pushStatus === 'sent' && context.lastPushText && (awaitingFirstResponse || now - context.lastPushAt < 86_400_000)) {
        parts.push(`你最近主动发过的话（已经发出，别再重复）：${JSON.stringify(context.lastPushText)}`);
    }
    return parts.join('\n');
}

