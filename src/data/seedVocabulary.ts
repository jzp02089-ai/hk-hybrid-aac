/**
 * Default habituation graph (seed vocabulary) for the three scenarios.
 * All text is Hong Kong Traditional Chinese / spoken Cantonese (zh-HK).
 * Every graph starts from the virtual `__START__` node, whose first edges are
 * 我 / 唔該 / 想 / 好 / 請問.
 */
import { START_TOKEN, type ScenarioId, type TransitionRecord } from '../types/aac';

export function makeTransitionId(scenario: ScenarioId, prevWord: string, nextWord: string): string {
  return `${scenario}::${prevWord}::${nextWord}`;
}

type Chains = Record<string, string[]>;

const HOSPITAL: Chains = {
  [START_TOKEN]: ['我', '唔該', '想', '好', '請問', '痛', '醫生', '姑娘', '藥', '水'],
  我: ['想', '好', '要', '唔舒服', '好痛', '需要', '瞓唔著', '想嘔'],
  唔該: ['幫我', '俾我', '開燈', '熄燈', '叫姑娘', '叫醫生', '攞水', '調較床'],
  想: ['飲水', '去廁所', '瞓覺', '食藥', '見醫生', '坐起身', '瞓低', '打電話', '返屋企'],
  好: ['痛', '辛苦', '唔舒服', '冷', '熱', '暈', '攰', '想嘔'],
  請問: ['幾時食藥', '幾時見醫生', '幾時可以出院', '幾時探病', '可唔可以', '姑娘喺邊'],
  痛: ['頭', '肚', '胸口', '腳', '背', '手', '喉嚨', '邊度'],
  醫生: ['幾時嚟', '我好痛', '我想問', '唔該'],
  姑娘: ['唔該', '幫我', '我想', '救命'],
  藥: ['幾時食', '食咗未', '好苦', '想轉藥'],
  水: ['唔該', '飲水', '熱水', '暖水', '凍水'],
  要: ['水', '藥', '廁所', '毛氈', '姑娘', '醫生'],
  幫我: ['叫姑娘', '叫醫生', '攞水', '轉身', '坐起身', '開冷氣', '熄燈'],
  飲水: ['唔該', '暖水', '凍水', '熱水'],
  去廁所: ['唔該', '幫我', '而家'],
  瞓覺: ['唔該', '熄燈', '好攰'],
  食藥: ['唔該', '攞水', '好苦'],
  好痛: ['頭', '肚', '胸口', '腳', '背', '手'],
  唔舒服: ['好暈', '想嘔', '好冷', '好熱', '喘氣'],
  頭: ['好痛', '好暈', '唔該'],
  肚: ['好痛', '想嘔', '唔該'],
  胸口: ['好痛', '好翳', '叫醫生'],
  叫姑娘: ['唔該', '而家', '好急'],
  叫醫生: ['唔該', '而家', '好急'],
};

const HOME: Chains = {
  [START_TOKEN]: ['我', '唔該', '想', '好', '請問', '食飯', '電視', '屋企人'],
  我: ['想', '好', '要', '返嚟', '聽日', '而家'],
  唔該: ['開燈', '熄燈', '開冷氣', '熄風扇', '攞水', '關門', '幫我'],
  想: ['食飯', '飲水', '沖涼', '瞓覺', '睇電視', '打電話', '出街', '休息', '去廁所'],
  好: ['攰', '肚餓', '口渴', '熱', '凍', '開心', '眼瞓'],
  請問: ['幾點', '邊個', '可唔可以', '屋企人幾時返', '聽日有咩'],
  食飯: ['而家', '好', '想食', '煮咩', '唔該'],
  電視: ['開', '關', '細聲啲', '大聲啲', '轉台'],
  屋企人: ['幾時返', '喺邊', '打電話', '唔該'],
  要: ['水', '藥', '毛氈', '廁所', '手機', '眼鏡'],
  幫我: ['攞水', '開燈', '熄燈', '開電視', '關電視', '打電話'],
  飲水: ['唔該', '暖水', '凍水', '熱水'],
  沖涼: ['而家', '水熱啲', '水凍啲', '唔該'],
  瞓覺: ['而家', '熄燈', '好眼瞓'],
  休息: ['一陣', '唔該', '好攰'],
  肚餓: ['想食飯', '想食麵', '食咩好', '唔該'],
  口渴: ['想飲水', '想飲茶', '唔該'],
  熱: ['開冷氣', '開風扇', '唔該'],
  凍: ['攞毛氈', '著多件衫', '關冷氣', '唔該'],
  開燈: ['唔該', '房', '廳'],
  開冷氣: ['唔該', '細力啲', '大力啲'],
  打電話: ['俾屋企人', '俾醫生', '唔該'],
};

const DINING: Chains = {
  [START_TOKEN]: ['我', '唔該', '想', '好', '請問', '飲茶', '埋單', '菜單'],
  我: ['想', '要', '食', '飲', '唔食', '對', '食素'],
  唔該: ['加茶', '埋單', '攞碗筷', '攞紙巾', '斟茶', '菜單', '幫我'],
  想: ['飲茶', '食點心', '叫嘢食', '飲水', '埋單', '加茶', '要碗筷', '打包'],
  好: ['肚餓', '飽', '凍', '熱', '鹹', '淡', '好食', '辣'],
  請問: ['有冇', '幾錢', '等幾耐', '有冇素食', '可唔可以走辣', '洗手間喺邊'],
  飲茶: ['兩位', '三位', '四位', '唔該', '有冇位'],
  菜單: ['唔該', '有冇相', '有冇素食', '推介咩'],
  埋單: ['唔該', '幾錢', '收唔收卡', '要收據'],
  食: ['點心', '飯', '麵', '粥', '素', '少少'],
  飲: ['茶', '水', '熱茶', '凍飲', '少少'],
  要: ['碗筷', '紙巾', '茶', '熱水', '收據', '膠袋'],
  點心: ['蝦餃', '燒賣', '腸粉', '叉燒包', '蘿蔔糕', '鳳爪', '流沙包', '蛋撻'],
  加茶: ['唔該', '熱啲', '淡啲', '濃啲'],
  叫嘢食: ['點心', '飯', '麵', '粥', '唔該'],
  打包: ['唔該', '兩份', '膠袋'],
  肚餓: ['想食點心', '想食飯', '想食粥', '唔該'],
  辣: ['唔好辣', '走辣', '少辣', '唔該'],
  鹹: ['唔好咁鹹', '加熱水', '唔該'],
  淡: ['加豉油', '加鹽', '唔該'],
  有冇: ['位', '素食', '熱茶', '粥', '甜品', '餐牌'],
  對: ['敏感', '花生敏感', '海鮮敏感', '蛋敏感'],
  好食: ['再嚟一籠', '多謝', '唔該'],
};

/** At least 12 fallback words per scenario (first five are mandatory). */
export const CORE_FALLBACK_WORDS: Record<ScenarioId, readonly string[]> = {
  hospital: ['我', '唔該', '想', '好', '請問', '痛', '醫生', '姑娘', '藥', '水', '廁所', '幫我', '好痛', '好暈', '多謝'],
  home: ['我', '唔該', '想', '好', '請問', '食飯', '飲水', '沖涼', '瞓覺', '電視', '屋企人', '幫我', '多謝', '休息', '廁所'],
  dining: ['我', '唔該', '想', '好', '請問', '飲茶', '埋單', '菜單', '點心', '加茶', '幫我', '多謝', '打包', '紙巾', '碗筷'],
};

const SEED_CHAINS: Record<ScenarioId, Chains> = {
  hospital: HOSPITAL,
  home: HOME,
  dining: DINING,
};

/** Seed weights are intentionally small so real usage quickly dominates. */
const MAX_SEED_WEIGHT = 6;

export function createSeedTransitions(now: number = Date.now()): TransitionRecord[] {
  const records: TransitionRecord[] = [];
  const seen = new Set<string>();
  (Object.keys(SEED_CHAINS) as ScenarioId[]).forEach((scenario) => {
    const chains = SEED_CHAINS[scenario];
    for (const [prevWord, nextWords] of Object.entries(chains)) {
      nextWords.forEach((nextWord, index) => {
        const id = makeTransitionId(scenario, prevWord, nextWord);
        if (seen.has(id)) return;
        seen.add(id);
        records.push({
          id,
          scenario,
          prevWord,
          nextWord,
          weight: Math.max(1, MAX_SEED_WEIGHT - index),
          lastUsed: now,
          isSeed: true,
        });
      });
    }
  });
  return records;
}
