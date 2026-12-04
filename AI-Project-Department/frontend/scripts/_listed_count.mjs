import { isListedCompany } from '../src/features/map/mapTags.js';
const res = await fetch('http://127.0.0.1:8787/api/atlas/data?industry=compute&trim=1');
const d = (await res.json()).data;
const listed = d.companies.filter(isListedCompany);
console.log('companies:', d.companies.length, 'listed by isListedCompany:', listed.length);
console.log('missing listed candidates:', d.companies.filter((c) => !isListedCompany(c) && (c.tags||[]).some((t)=>/上市|挂牌/.test(t))).slice(0,5).map(c=>({name:c.name,tags:c.tags,companyType:c.companyType})));
