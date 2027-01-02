/**
 * zh-HK guard for Tier 2 (SLM) output: normalize-then-validate.
 *
 * Pipeline (see `sanitizeSlmCandidates`):
 *   1. strip `<think>…</think>`, bullets / numbering, surrounding quotes
 *   2. deterministic Simplified → Hong Kong Traditional normalizer
 *   3. reject lines that still contain Simplified-only characters, or fall
 *      outside 2–28 characters, then de-duplicate (max 3).
 *
 * The same Simplified detector is reused by the vocabulary importer.
 */

// ---------------------------------------------------------------------------
// Step 1: strip reasoning blocks and list formatting
// ---------------------------------------------------------------------------

export function stripThinkAndFormatting(raw: string): string {
  let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '');
  // A stray closing tag means everything before it was reasoning.
  const lastClose = text.toLowerCase().lastIndexOf('</think>');
  if (lastClose !== -1) text = text.slice(lastClose + '</think>'.length);
  // Truncated reasoning block: drop to the end.
  text = text.replace(/<think>[\s\S]*$/i, '');
  return text.trim();
}

const QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ['“', '”'],
  ['‘', '’'],
  ['「', '」'],
  ['『', '』'],
  ['《', '》'],
];

const LEADING_LIST_MARKER =
  /^\s*(?:[-*•·●▪‣►▶]+\s*|\(?\d{1,2}\s*[.)、:：）]\s*|[一二三四五六七八九十]{1,2}\s*[、.．]\s*)/;

export function cleanCandidateLine(line: string): string {
  let out = line.trim();
  let previous: string;
  do {
    previous = out;
    out = out.replace(LEADING_LIST_MARKER, '').trim();
    out = out.replace(/\*\*/g, '').trim();
    for (const [open, close] of QUOTE_PAIRS) {
      if (out.length >= 2 && out.startsWith(open) && out.endsWith(close)) {
        out = out.slice(open.length, out.length - close.length).trim();
      }
    }
    // Dangling single quote at either end.
    out = out.replace(/^["“「『]\s*/, '').replace(/\s*["”」』]$/, '').trim();
  } while (out !== previous);
  return out;
}

// ---------------------------------------------------------------------------
// Step 2: Simplified → Traditional (HK) normalizer
// ---------------------------------------------------------------------------

/**
 * Space-separated tokens of exactly two characters: `<simplified><traditional>`.
 * Only characters that are never valid in Hong Kong Traditional text appear as
 * the first character. Context-dependent characters (里 面 后) are handled
 * separately in `applyContextRules`.
 */
const S2T_PAIRS = `
饮飲 点點 帮幫 药藥 吗嗎 个個 冻凍 热熱 头頭 医醫 护護 厕廁 谢謝 欢歡 买買 这這 边邊 觉覺 听聽
说說 给給 让讓 过過 开開 关關 灯燈 电電 话話 饭飯 汤湯 纸紙 没沒 对對 请請 问問 现現 时時 间間
经經 样樣 还還 会會 来來 进進 动動 劳勞 气氣 温溫 咸鹹 饱飽 饿餓 晕暈 痒癢 肿腫 轮輪 镜鏡 机機
厅廳 门門 风風
们們 爱愛 马馬 么麼 儿兒 习習 书書 卖賣 钱錢 银銀 钟鐘 长長 见見 观觀 视視 记記 认認 识識 讲講
读讀 写寫 误誤 该該 应應 当當 为為 从從 无無 与與 专專 业業 东東 两兩 学學 号號 吓嚇 叹嘆 难難
张張 带帶 总總 发發 变變 实實 术術 脑腦 脸臉 脚腳 脏臟 肠腸 颈頸 肤膚 齿齒 肾腎 疗療 针針 输輸
烧燒 烫燙 凉涼 湿濕 净淨 洁潔 厨廚 炉爐 锅鍋 盘盤 袜襪 裤褲 衬襯 钥鑰 锁鎖 备備 准準 须須 办辦
担擔 愿願 怀懷 恶惡 惊驚 忧憂 虑慮 烦煩 闷悶 恼惱 戏戲 乐樂 声聲 响響 闹鬧 静靜 稳穩 紧緊 软軟
轻輕 宽寬 远遠 离離 条條 种種 层層 楼樓 梦夢 睁睜 闭閉 图圖 笔筆 红紅 蓝藍 绿綠 黄黃 颜顏 谁誰
讨討 厌厭 谅諒 鱼魚 鸡雞 鸭鴨 猪豬 虾蝦 饺餃 馒饅 盐鹽 酱醬 柠檸 苹蘋 萝蘿 葱蔥 炖燉 浓濃 鲜鮮
腻膩 够夠 单單 结結 账賬 员員 柜櫃 岁歲 鸟鳥 车車 贵貴 费費 货貨 价價 饼餅 馆館 体體 弯彎 伤傷
险險 灭滅 扫掃 抢搶 拥擁 挂掛 挤擠 换換 摆擺 摇搖 夹夾 运運 转轉 选選 递遞 迟遲 适適 邮郵 邻鄰
郑鄭 钢鋼 铁鐵 铃鈴 链鏈 错錯 键鍵 镇鎮 阳陽 阴陰 阵陣 阶階 际際 陆陸 陈陳 随隨 隐隱 雾霧 顶頂
项項 顺順 顾顧 顿頓 预預 领領 题題 额額 飞飛 饥飢 饰飾 饲飼 驶駛 驻駐 驾駕 骂罵 验驗 骗騙 鸣鳴
龙龍 齐齊 宝寶 宁寧 导導 将將 尝嘗 属屬 岛島 币幣 师師 帘簾 广廣 庆慶 库庫 异異 弃棄 归歸 录錄
径徑 忆憶 恳懇 惩懲 愤憤 懒懶 户戶 执執 扩擴 扬揚 报報 拟擬 择擇 损損 据據 数數 断斷 旧舊 显顯
晓曉 暂暫 杂雜 权權 极極 构構 枪槍 栏欄 树樹 档檔 桥橋 检檢 欧歐 毁毀 毕畢 汇匯 汉漢 沟溝 济濟
浅淺 测測 浇澆 浊濁 涛濤 润潤 涨漲 渐漸 湾灣 满滿 滚滾 滤濾 滨濱 灵靈 灾災 炼煉 烂爛 爷爺 狭狹
独獨 狮獅 猎獵 献獻 猫貓 环環 画畫 畅暢 疯瘋 监監 盖蓋 矿礦 码碼 砖磚 础礎 确確 碍礙 礼禮 祸禍
秃禿 积積 称稱 窃竊 竞競 笋筍 筑築 签簽 简簡 粮糧 纠糾 约約 级級 纪紀 纯純 纱紗 纲綱 纳納 线線
练練 组組 细細 织織 终終 绍紹 绑綁 绒絨 绕繞 绘繪 络絡 绝絕 统統 继繼 续續 维維 编編 缘緣 缩縮
网網 罗羅 罚罰 职職 联聯 聪聰 肃肅 胁脅 胆膽 胜勝 脉脈 脱脫 艰艱 艺藝 节節 苏蘇 获獲 营營 虽雖
蚁蟻 补補 袄襖 装裝 规規 览覽 誉譽 计計 订訂 讯訊 许許 论論 设設 访訪 证證 评評 诉訴 词詞 译譯
试試 诗詩 诚誠 询詢 详詳 语語 课課 调調 谈談 谊誼 谋謀 谎謊 谐諧 谓謂 谱譜 贝貝 负負 财財 责責
败敗 质質 购購 贯貫 贴貼 贷貸 贸貿 贺賀 资資 赏賞 赔賠 赚賺 赛賽 赞贊 赠贈 赢贏 趋趨 跃躍 轨軌
载載 轿轎 较較 辅輔 辆輛 辈輩 辉輝 辑輯 辞辭 辩辯 达達 迁遷 迈邁 连連 违違 遗遺
`;

function parsePairs(spec: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const token of spec.split(/\s+/)) {
    if (!token) continue;
    const chars = Array.from(token);
    if (chars.length !== 2) {
      throw new Error(`zhHkGuard: malformed S2T pair "${token}"`);
    }
    map.set(chars[0], chars[1]);
  }
  return map;
}

export const SIMPLIFIED_TO_TRADITIONAL: ReadonlyMap<string, string> = parsePairs(S2T_PAIRS);

/** Multi-character lexical replacements applied before the char map. */
const LEXICAL_REPLACEMENTS: ReadonlyArray<readonly [string, string]> = [
  ['空调', '冷氣'],
  ['空調', '冷氣'],
  ['护士', '姑娘'],
  ['護士', '姑娘'],
  ['卫生间', '廁所'],
  ['衛生間', '廁所'],
  ['洗手间', '洗手間'],
  ['头发', '頭髮'],
  ['理发', '理髮'],
  ['白发', '白髮'],
  ['什么', '什麼'],
];

function applyContextRules(text: string): string {
  let out = text;
  // 面 → 麵 only in food contexts (出面/上面/見面/方面… stay untouched).
  out = out.replace(/(?<=[湯汤炒撈捞拉碗碟食吃煮泡粉])面/g, '麵');
  out = out.replace(/面(?=[包線线條条餅饼粉])/g, '麵');
  // 里 → 裡 only after place / container words (公里, 鄉里 stay untouched).
  out = out.replace(/(?<=[這这那哪邊边屋家房冰廁厕車车袋心裡])里/g, '裡');
  // 后 → 後 (皇后 / 王后 / 太后 stay).
  out = out.replace(/(?<![皇王太])后/g, '後');
  return out;
}

export function normalizeToHkTraditional(text: string): string {
  let out = text;
  for (const [from, to] of LEXICAL_REPLACEMENTS) {
    out = out.split(from).join(to);
  }
  out = applyContextRules(out);
  let result = '';
  for (const ch of out) {
    result += SIMPLIFIED_TO_TRADITIONAL.get(ch) ?? ch;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Step 3: strict Simplified-only detection
// ---------------------------------------------------------------------------

/** Simplified-only characters that we deliberately do not auto-convert. */
const EXTRA_SIMPLIFIED_ONLY =
  '亿亏仅仓众优伞伟传伦侠侣俭债倾偿储兑党兰农冯击创刘则刚剧剑剂劝励勋匀华协卫卷区压历县参双叙叠吨启哑唤啸喷团园围场坏块坚坛坝垒墙壮处奋奖妇妈姗娄娱婴孙宾寻尔尘岗峡崭帅帜废弹强彦彻悬慑搀摄摊撑敌斋斗斩';

/**
 * Characters that must NEVER be listed here: authentic HK / Traditional
 * characters such as 唔 嘅 喺 咗 佢 啲 畀 俾 嘢 嚟 冇 嗰 咁 攰 瞓 睇 搵 拎 攞 熄
 * 較 面 里 床 房 窗 扇 痛 茶 冷 暖 甜 辣 粉 粥 咳 喘 累 睡 醒 椅 沒 台 晒.
 */
export const SIMPLIFIED_ONLY_CHARS: ReadonlySet<string> = new Set<string>([
  ...SIMPLIFIED_TO_TRADITIONAL.keys(),
  ...Array.from(EXTRA_SIMPLIFIED_ONLY),
]);

export function findSimplifiedChars(text: string): string[] {
  const found = new Set<string>();
  for (const ch of text) {
    if (SIMPLIFIED_ONLY_CHARS.has(ch)) found.add(ch);
  }
  return Array.from(found);
}

export function containsSimplifiedChinese(text: string): boolean {
  for (const ch of text) {
    if (SIMPLIFIED_ONLY_CHARS.has(ch)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Full pipeline
// ---------------------------------------------------------------------------

export const MIN_SENTENCE_CHARS = 2;
export const MAX_SENTENCE_CHARS = 28;

const HAN = /\p{Script=Han}/u;

export function sanitizeSlmCandidates(raw: string, maxCount = 3): string[] {
  const stripped = stripThinkAndFormatting(raw);
  if (!stripped) return [];

  const seen = new Set<string>();
  const accepted: string[] = [];

  for (const rawLine of stripped.split(/\r?\n/)) {
    const cleaned = cleanCandidateLine(rawLine);
    if (!cleaned) continue;
    const normalized = normalizeToHkTraditional(cleaned);
    if (containsSimplifiedChinese(normalized)) continue;
    const length = Array.from(normalized).length;
    if (length < MIN_SENTENCE_CHARS || length > MAX_SENTENCE_CHARS) continue;
    if (!HAN.test(normalized)) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    accepted.push(normalized);
    if (accepted.length >= maxCount) break;
  }
  return accepted;
}

/**
 * Sanitize Tier 2 word-choice output into 1–5 char Hong Kong Traditional
 * Cantonese chips, excluding already-selected tokens and visible Tier 1 words.
 */
export function sanitizeWordChips(
  rawText: string,
  selectedTokens: readonly string[],
  excludeWords: readonly string[],
  maxChips = 8,
): string[] {
  if (maxChips <= 0) return [];

  // Strip closed or truncated <think> blocks (plus stray closing tag) and markdown fence markers while preserving inner text.
  let stripped = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const lastClose = stripped.toLowerCase().lastIndexOf('</think>');
  if (lastClose !== -1) {
    stripped = stripped.slice(lastClose + '</think>'.length);
  }
  stripped = stripped
    .replace(/<think>[\s\S]*$/gi, '')
    .replace(/`{3}[a-zA-Z]*\s*/g, '')
    .replace(/`{3}/g, '')
    .trim();

  if (!stripped) return [];

  const blocked = new Set(
    [...selectedTokens, ...excludeWords]
      .map((w) => normalizeToHkTraditional(w.trim()))
      .filter(Boolean),
  );
  const seen = new Set<string>();
  const results: string[] = [];

  // Split primarily by newline, also tolerating comma/slash separators from 0.6B–0.8B models.
  const rawParts = stripped.split(/[\r\n,，、|｜/／]+/);

  for (const part of rawParts) {
    // Reject full-sentence or multi-clause fragments before stripping sentence punctuation.
    if (/[。！？!?；;]/.test(part)) continue;

    const cleaned = part
      .replace(/^[\s\d.\-•*·()（）\[\]「」『』"'`]+/, '')
      .replace(/[\s.,，、:：()（）\[\]「」『』"'`]+$/, '')
      .trim();

    if (!cleaned) continue;

    const normalized = normalizeToHkTraditional(cleaned);

    // Keep 1-char words (e.g., 水, 痛, 凍) up to 5-char short phrases (e.g., 唔舒服, 止痛藥).
    const charLen = [...normalized].length;
    if (charLen < 1 || charLen > 5) continue;

    // Reject pure ASCII / digits or residual Simplified-only characters.
    if (/^[A-Za-z0-9\s]+$/.test(normalized)) continue;
    if (containsSimplifiedChinese(normalized)) continue;

    if (blocked.has(normalized) || seen.has(normalized)) continue;

    seen.add(normalized);
    results.push(normalized);
    if (results.length >= maxChips) break;
  }

  return results;
}
