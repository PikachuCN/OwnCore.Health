export const MEDICATION_CATEGORIES = [
  '代谢降糖',
  '痛风降尿酸',
  '心血管降压',
  '甲状腺',
  '呼吸与过敏',
  '退热止痛',
  '消化胃肠',
  '营养补充',
] as const;

export type MedicationCategory = (typeof MEDICATION_CATEGORIES)[number];

export interface MedicationLibraryEntry {
  id: string;
  name: string;
  category: MedicationCategory;
  aliases: readonly string[];
  defaultDose: string;
  commonDoses: readonly string[];
  unit: string;
  route: string;
  defaultFrequency: 'daily' | 'weekly' | 'prn';
  bodyRegion: string;
  defaultInstructions: string;
}

export const MEDICATION_LIBRARY: readonly MedicationLibraryEntry[] = [
  // 1. 代谢降糖 (4)
  {
    id: 'metformin_xr',
    name: '二甲双胍缓释片',
    category: '代谢降糖',
    aliases: ['格华止', '二甲双胍', 'Metformin'],
    defaultDose: '500',
    commonDoses: ['250', '500', '1000'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'metabolic',
    defaultInstructions: '随晚餐整片吞服，减少胃肠道不适',
  },
  {
    id: 'acarbose',
    name: '阿卡波糖片',
    category: '代谢降糖',
    aliases: ['拜唐苹', '卡博平', '阿卡波糖'],
    defaultDose: '50',
    commonDoses: ['25', '50', '100'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'metabolic',
    defaultInstructions: '用餐前即刻整片吞服或与前几口主食一起嚼服',
  },
  {
    id: 'dapagliflozin',
    name: '达格列净片',
    category: '代谢降糖',
    aliases: ['安达唐', '达格列净', 'SGLT2'],
    defaultDose: '10',
    commonDoses: ['5', '10'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'metabolic',
    defaultInstructions: '每日一次晨起口服，注意适量饮水',
  },
  {
    id: 'sitagliptin',
    name: '西格列汀片',
    category: '代谢降糖',
    aliases: ['捷诺维', '西格列汀', 'DPP-4'],
    defaultDose: '100',
    commonDoses: ['50', '100'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'metabolic',
    defaultInstructions: '每日一次口服，不受进餐时间限制',
  },

  // 2. 痛风降尿酸 (4)
  {
    id: 'febuxostat',
    name: '非布司他片',
    category: '痛风降尿酸',
    aliases: ['优立通', '菲布力', '非布司他'],
    defaultDose: '40',
    commonDoses: ['20', '40', '80'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'metabolic',
    defaultInstructions: '每日一次口服，按医嘱复查血尿酸与肝功能',
  },
  {
    id: 'benzbromarone',
    name: '苯溴马隆片',
    category: '痛风降尿酸',
    aliases: ['立加利仙', '苯溴马隆'],
    defaultDose: '50',
    commonDoses: ['25', '50'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'metabolic',
    defaultInstructions: '早餐后口服，服药期间保持充足饮水',
  },
  {
    id: 'allopurinol',
    name: '别嘌醇片',
    category: '痛风降尿酸',
    aliases: ['别嘌醇', 'Allopurinol'],
    defaultDose: '100',
    commonDoses: ['50', '100', '200'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'metabolic',
    defaultInstructions: '饭后口服，如出现皮疹等过敏反应请立即停药就医',
  },
  {
    id: 'sodium_bicarbonate',
    name: '碳酸氢钠片',
    category: '痛风降尿酸',
    aliases: ['小苏打片', '碱化尿液', '碳酸氢钠'],
    defaultDose: '500',
    commonDoses: ['500', '1000'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'metabolic',
    defaultInstructions: '辅助碱化尿液，请遵医嘱监测尿 pH 值',
  },

  // 3. 心血管降压 (4)
  {
    id: 'amlodipine',
    name: '苯磺酸氨氯地平片',
    category: '心血管降压',
    aliases: ['络活喜', '氨氯地平', '地平'],
    defaultDose: '5',
    commonDoses: ['2.5', '5', '10'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'cardiovascular',
    defaultInstructions: '每日一次固定时间口服，定时监测血压',
  },
  {
    id: 'nifedipine_cr',
    name: '硝苯地平控释片',
    category: '心血管降压',
    aliases: ['拜新同', '硝苯地平', '控释片'],
    defaultDose: '30',
    commonDoses: ['30', '60'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'cardiovascular',
    defaultInstructions: '整片温水吞服，不可掰开或嚼碎',
  },
  {
    id: 'valsartan',
    name: '缬沙坦胶囊',
    category: '心血管降压',
    aliases: ['代文', '缬沙坦', '沙坦'],
    defaultDose: '80',
    commonDoses: ['80', '160'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'cardiovascular',
    defaultInstructions: '每日一次口服，按计划复查血压与肾功能',
  },
  {
    id: 'atorvastatin',
    name: '阿托伐他汀钙片',
    category: '心血管降压',
    aliases: ['立普妥', '阿乐', '阿托伐他汀', '他汀'],
    defaultDose: '20',
    commonDoses: ['10', '20', '40'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'cardiovascular',
    defaultInstructions: '每日一次固定时间口服，定期复查血脂与转氨酶',
  },

  // 4. 甲状腺 (4)
  {
    id: 'levothyroxine',
    name: '左甲状腺素钠片',
    category: '甲状腺',
    aliases: ['优甲乐', '雷替斯', '左甲状腺素', 'L-T4'],
    defaultDose: '50',
    commonDoses: ['25', '50', '75', '100'],
    unit: 'μg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'thyroid',
    defaultInstructions: '早餐前 30-60 分钟空腹清水送服，与钙铁剂间隔至少 4 小时',
  },
  {
    id: 'methimazole',
    name: '甲巯咪唑片',
    category: '甲状腺',
    aliases: ['赛治', '他巴唑', '甲巯咪唑'],
    defaultDose: '10',
    commonDoses: ['5', '10', '15'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'thyroid',
    defaultInstructions: '遵医嘱定时口服，按计划复查甲功与血常规',
  },
  {
    id: 'propylthiouracil',
    name: '丙硫氧嘧啶片',
    category: '甲状腺',
    aliases: ['PTU', '丙硫氧嘧啶'],
    defaultDose: '50',
    commonDoses: ['50', '100'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'thyroid',
    defaultInstructions: '遵医嘱分次口服，定期复查甲功与肝功能',
  },
  {
    id: 'selenium_yeast',
    name: '硒酵母片',
    category: '甲状腺',
    aliases: ['西维尔', '补硒', '硒酵母'],
    defaultDose: '100',
    commonDoses: ['50', '100', '200'],
    unit: 'μg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'thyroid',
    defaultInstructions: '嚼服或温水送服，按医嘱疗程使用',
  },

  // 5. 呼吸与过敏 (4)
  {
    id: 'loratadine',
    name: '氯雷他定片',
    category: '呼吸与过敏',
    aliases: ['开瑞坦', '氯雷他定', '抗过敏'],
    defaultDose: '10',
    commonDoses: ['5', '10'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'prn',
    bodyRegion: 'respiratory',
    defaultInstructions: '过敏症状发作时每日一次，睡前服用更佳',
  },
  {
    id: 'cetirizine',
    name: '盐酸西替利嗪片',
    category: '呼吸与过敏',
    aliases: ['仙特明', '西替利嗪', '抗过敏'],
    defaultDose: '10',
    commonDoses: ['5', '10'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'prn',
    bodyRegion: 'respiratory',
    defaultInstructions: '晚餐时或睡前口服，注意轻度嗜睡可能',
  },
  {
    id: 'mometasone_nasal',
    name: '糠酸莫米松鼻喷雾剂',
    category: '呼吸与过敏',
    aliases: ['内舒拿', '鼻喷剂', '莫米松'],
    defaultDose: '2',
    commonDoses: ['1', '2'],
    unit: '喷',
    route: '鼻喷',
    defaultFrequency: 'daily',
    bodyRegion: 'respiratory',
    defaultInstructions: '每侧鼻孔各 1 喷，每日一次，喷头略朝向鼻翼外侧',
  },
  {
    id: 'montelukast',
    name: '孟鲁司特钠咀嚼片',
    category: '呼吸与过敏',
    aliases: ['顺尔宁', '孟鲁司特'],
    defaultDose: '5',
    commonDoses: ['4', '5', '10'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'respiratory',
    defaultInstructions: '睡前嚼服，儿童剂量请严格按年龄体重遵医嘱',
  },

  // 6. 退热止痛 (4)
  {
    id: 'ibuprofen_susp',
    name: '布洛芬混悬液',
    category: '退热止痛',
    aliases: ['美林', '布洛芬', '退烧药'],
    defaultDose: '5',
    commonDoses: ['2.5', '4', '5', '7.5', '10'],
    unit: 'mL',
    route: '口服',
    defaultFrequency: 'prn',
    bodyRegion: 'other',
    defaultInstructions: '使用前摇匀，按体重遵医嘱退热，两次间隔至少 6 小时',
  },
  {
    id: 'acetaminophen',
    name: '对乙酰氨基酚片',
    category: '退热止痛',
    aliases: ['泰诺林', '扑热息痛', '必理通', '对乙酰氨基酚'],
    defaultDose: '500',
    commonDoses: ['250', '500'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'prn',
    bodyRegion: 'other',
    defaultInstructions: '按需退热止痛，24 小时内不超过 4 次，避免叠加复方感冒药',
  },
  {
    id: 'celecoxib',
    name: '塞来昔布胶囊',
    category: '退热止痛',
    aliases: ['西乐葆', '塞来昔布', '消炎止痛'],
    defaultDose: '200',
    commonDoses: ['100', '200'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'prn',
    bodyRegion: 'musculoskeletal',
    defaultInstructions: '餐后口服，按医嘱短期抗炎止痛',
  },
  {
    id: 'diclofenac_gel',
    name: '双氯芬酸二乙胺乳胶剂',
    category: '退热止痛',
    aliases: ['扶他林', '外用止痛膏', '双氯芬酸'],
    defaultDose: '1',
    commonDoses: ['1', '2'],
    unit: '次',
    route: '外用',
    defaultFrequency: 'prn',
    bodyRegion: 'musculoskeletal',
    defaultInstructions: '局部疼痛处外涂轻揉，避开破损皮肤与眼口黏膜',
  },

  // 7. 消化胃肠 (4)
  {
    id: 'omeprazole',
    name: '奥美拉唑肠溶胶囊',
    category: '消化胃肠',
    aliases: ['洛赛克', '奥美拉唑', '抑酸'],
    defaultDose: '20',
    commonDoses: ['10', '20', '40'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'digestive',
    defaultInstructions: '早餐前 30 分钟整粒吞服，不可嚼碎或打开胶囊',
  },
  {
    id: 'rabeprazole',
    name: '雷贝拉唑钠肠溶片',
    category: '消化胃肠',
    aliases: ['波利特', '雷贝拉唑'],
    defaultDose: '10',
    commonDoses: ['10', '20'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'digestive',
    defaultInstructions: '餐前整片吞服，按疗程遵医嘱使用',
  },
  {
    id: 'hydrotalcite',
    name: '铝碳酸镁咀嚼片',
    category: '消化胃肠',
    aliases: ['达喜', '胃药', '铝碳酸镁'],
    defaultDose: '500',
    commonDoses: ['500', '1000'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'prn',
    bodyRegion: 'digestive',
    defaultInstructions: '餐后 1-2 小时或胃部不适时嚼服，与其他药物间隔 1-2 小时',
  },
  {
    id: 'montmorillonite',
    name: '蒙脱石散',
    category: '消化胃肠',
    aliases: ['思密达', '止泻', '蒙脱石'],
    defaultDose: '3',
    commonDoses: ['1.5', '3'],
    unit: 'g',
    route: '口服',
    defaultFrequency: 'prn',
    bodyRegion: 'digestive',
    defaultInstructions: '倒入约 50mL 温水中搅匀尽快服用，与其他药物间隔 2 小时',
  },

  // 8. 营养补充 (4)
  {
    id: 'vitamin_d3',
    name: '维生素 D3 软胶囊',
    category: '营养补充',
    aliases: ['维D', 'VD3', '星鲨', '维生素D'],
    defaultDose: '400',
    commonDoses: ['400', '800', '1000', '2000'],
    unit: 'IU',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'musculoskeletal',
    defaultInstructions: '随餐口服吸收更佳，可结合 25-羟维生素 D 检验调整',
  },
  {
    id: 'calcium_d3',
    name: '碳酸钙 D3 片',
    category: '营养补充',
    aliases: ['钙尔奇', '迪巧', '补钙', '碳酸钙'],
    defaultDose: '600',
    commonDoses: ['300', '600'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'musculoskeletal',
    defaultInstructions: '随餐或餐后服用；若同时服优甲乐需间隔至少 4 小时',
  },
  {
    id: 'folic_acid',
    name: '叶酸片',
    category: '营养补充',
    aliases: ['斯利安', '叶酸', 'Folic Acid'],
    defaultDose: '0.4',
    commonDoses: ['0.4', '0.8', '5'],
    unit: 'mg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'metabolic',
    defaultInstructions: '每日一次固定时间口服',
  },
  {
    id: 'mecobalamin',
    name: '甲钴胺片',
    category: '营养补充',
    aliases: ['弥可保', '维生素B12', '甲钴胺'],
    defaultDose: '500',
    commonDoses: ['500'],
    unit: 'μg',
    route: '口服',
    defaultFrequency: 'daily',
    bodyRegion: 'other',
    defaultInstructions: '饭后口服，避光密封保存',
  },
];

export function searchMedicationLibrary(
  query: string,
  category?: MedicationCategory | '全部' | null,
): MedicationLibraryEntry[] {
  const q = query.trim().toLowerCase();
  const filterCat = category && category !== '全部' ? category : null;

  return MEDICATION_LIBRARY.filter((entry) => {
    if (filterCat && entry.category !== filterCat) {
      return false;
    }
    if (!q) return true;

    if (entry.name.toLowerCase().includes(q)) return true;
    if (entry.category.toLowerCase().includes(q)) return true;
    if (entry.route.toLowerCase().includes(q)) return true;
    if (entry.aliases.some((alias) => alias.toLowerCase().includes(q))) {
      return true;
    }
    return false;
  });
}

export function findLibraryEntryByName(
  medicationName?: string | null,
): MedicationLibraryEntry | undefined {
  const cleaned = (medicationName ?? '').trim().toLowerCase();
  if (!cleaned) return undefined;
  return MEDICATION_LIBRARY.find(
    (entry) =>
      entry.name.toLowerCase() === cleaned ||
      entry.name.toLowerCase().includes(cleaned) ||
      cleaned.includes(entry.name.toLowerCase()) ||
      entry.aliases.some((alias) => {
        const low = alias.toLowerCase();
        return low === cleaned || cleaned.includes(low);
      }),
  );
}
