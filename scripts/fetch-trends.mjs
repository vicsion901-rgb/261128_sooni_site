// 급상승 데이터 수집: GitHub Actions가 3시간마다 실행해 data/trends.json을 갱신한다.
// 출처 정책(2026-11-29 확인):
// - Google Trends RSS: "subject to the Google Terms of Service ... attribute the information to Google"
//   → 검색어 이름과 순서만 사용. RSS에 딸린 기사 제목·언론사 사진·검색량(approx_traffic)은 쓰지 않는다.
// - Wikimedia Pageviews API: CC0. 식별 가능한 User-Agent 필수.
// - Google News RSS는 "personal, non-commercial use" 한정이라 사용하지 않는다.
import { writeFile, mkdir } from 'node:fs/promises';

const UA = 'SOONI-trends/0.1 (https://1sooni.com)';

async function get(url, accept) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: accept } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r;
}

const decode = s => s.replace(/<!\[CDATA\[(.*?)\]\]>/gs, '$1')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();

// 한국 피드에 섞여 나오는 외국어(베트남어·태국어 등) 검색어와 문장형 질의를 거른다.
const isKoreanFeedKeyword = k => k.length <= 30 && (/[가-힣]/.test(k) || /^[\x20-\x7E]+$/.test(k));

async function googleTrends() {
  const xml = await (await get('https://trends.google.com/trending/rss?geo=KR', 'application/rss+xml')).text();
  const items = [...xml.matchAll(/<item>(.*?)<\/item>/gs)].map(m => m[1]);
  return items.map(it => ({
    keyword: decode((it.match(/<title>(.*?)<\/title>/s) || [])[1] || ''),
    startedAt: new Date((it.match(/<pubDate>(.*?)<\/pubDate>/s) || [])[1]).toISOString(),
  })).filter(x => x.keyword && isKoreanFeedKeyword(x.keyword));
}

const ymd = d => d.toISOString().slice(0, 10).replace(/-/g, '/');
const SKIP = /^(위키백과:|특수:|틀:|분류:|파일:|포털:|사용자:|도움말:)|^대문$/;

async function wikiTop(date) {
  const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/top/ko.wikipedia/all-access/${ymd(date)}`;
  const j = await (await get(url, 'application/json')).json();
  return j.items[0].articles.map(a => a.article).filter(a => !SKIP.test(a));
}

// 위키백과: 어제 상위 50개 중 일주일 전 상위 200개에 없던 문서 = 새로 관심이 몰린 주제.
// 늘 상위에 있는 방송사·포털성 문서를 자연스럽게 걸러낸다.
async function wikipediaRising() {
  for (let back = 1; back <= 3; back++) {
    const day = new Date(Date.now() - back * 864e5);
    try {
      const [now, before] = await Promise.all([wikiTop(day), wikiTop(new Date(day - 7 * 864e5))]);
      const old = new Set(before.slice(0, 200));
      const rising = now.slice(0, 50).filter(a => !old.has(a)).slice(0, 12)
        .map(a => ({ title: a.replace(/_/g, ' '), url: `https://ko.wikipedia.org/wiki/${encodeURIComponent(a)}` }));
      return { date: day.toISOString().slice(0, 10), items: rising };
    } catch (e) {
      if (!String(e.message).startsWith('404')) throw e; // 집계 지연이면 하루 더 이전으로
    }
  }
  throw new Error('wikipedia: no data for last 3 days');
}

const out = { updatedAt: new Date().toISOString(), google: { items: [], error: null }, wikipedia: { date: null, items: [], error: null } };
try { out.google.items = await googleTrends(); } catch (e) { out.google.error = e.message; }
try { Object.assign(out.wikipedia, await wikipediaRising()); } catch (e) { out.wikipedia.error = e.message; }

await mkdir('data', { recursive: true });
await writeFile('data/trends.json', JSON.stringify(out, null, 2) + '\n');
console.log(`google ${out.google.items.length} (${out.google.error || 'ok'}), wikipedia ${out.wikipedia.items.length} (${out.wikipedia.error || 'ok'})`);
if (out.google.error && out.wikipedia.error) process.exit(1);
