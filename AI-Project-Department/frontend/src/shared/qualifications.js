// 企业资质标签口径：企业信息表里的 7 个科技资质列（「（是/否）」或「…标识」）。
// 解析（atlasDataSource）、地图标签条（mapTags）、企业详情卡（CompanyDetail）
// 共用这一份定义，避免三处各写一套列名后出现对不上的情况。
//
// label：地图/详情卡上展示的短标签；fullLabel：列名的完整中文口径（提示用）；
// aliases：表头别名，按「完整列名 → 简写」排列，第一个用于展示与提示。
export const QUALIFICATION_TAGS = [
  {
    key: 'highTech',
    label: '高新技术',
    fullLabel: '高新技术企业',
    aliases: ['高新技术企业标识', '高新技术企业（是/否）', '高新技术企业', '高新技术'],
  },
  {
    key: 'techSme',
    label: '科技型中小',
    fullLabel: '科技型中小企业',
    aliases: ['科技型中小企业标识', '科技型中小企业（是/否）', '科技型中小企业', '科技型中小'],
  },
  {
    key: 'littleGiant',
    label: '专精特新小巨人',
    fullLabel: '专精特新小巨人企业',
    aliases: [
      '专精特新小巨人企业标识',
      '专精特新小巨人企业（是/否）',
      '专精特新小巨人企业',
      '专精特新小巨人',
      '小巨人企业',
      '小巨人（是/否）',
      '小巨人',
    ],
  },
  {
    key: 'srdiSme',
    label: '专精特新中小',
    fullLabel: '专精特新中小企业',
    aliases: ['专精特新中小企业标识', '专精特新中小企业（是/否）', '专精特新中小企业', '专精特新中小'],
  },
  {
    key: 'techInnovationDemo',
    label: '技术创新示范',
    fullLabel: '国家技术创新示范企业',
    aliases: [
      '国家技术创新示范企业标识',
      '国家技术创新示范企业（是/否）',
      '国家技术创新示范企业',
      '技术创新示范企业',
      '技术创新示范',
    ],
  },
  {
    key: 'manufacturingChampion',
    label: '单项冠军',
    fullLabel: '国家级制造业单项冠军企业',
    aliases: [
      '国家级制造业单项冠军企业标识',
      '国家级制造业单项冠军企业（是/否）',
      '国家级制造业单项冠军企业',
      '国家级制造业单项冠军',
      '制造业单项冠军',
    ],
  },
  {
    key: 'innovativeSme',
    label: '创新型中小',
    fullLabel: '创新型中小企业',
    aliases: ['创新型中小企业标识', '创新型中小企业（是/否）', '创新型中小企业', '创新型中小'],
  },
];

export const QUALIFICATION_TAG_KEYS = QUALIFICATION_TAGS.map((tag) => tag.key);

/** 某企业是否具备指定资质；解析结果放在 company.qualifications[key]（布尔值）。 */
export function hasQualification(company, key) {
  return Boolean(company?.qualifications?.[key]);
}

/** 企业已具备的资质定义列表（详情卡按此顺序渲染标签）。 */
export function companyQualificationTags(company) {
  if (!company?.qualifications) return [];
  return QUALIFICATION_TAGS.filter((tag) => company.qualifications[tag.key]);
}
