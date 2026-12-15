import { beijing, type SaleTime } from './domain.js';
export const saleSource = 'https://hzfw.12306.cn/zgzfw/resources/web/qssjcx.html';
// Derive the release date only from a fresh, visible official presale calendar.
export function deriveSaleTime(travelDate: string, stationTime: string, calendar: string, now = Date.now()): SaleTime {
  const checkedAt = new Date(now).toISOString();
  const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  const fresh = calendar.match(/今天是\s*(\d{4})年(\d{1,2})月(\d{1,2})日/);
  const until = calendar.match(/互联网\/手机及电话订票\s*[:：]\s*售至\s*(\d{1,2})月(\d{1,2})日/);
  const fallback = { checkedAt, source: saleSource, message: '官网未返回可核实的起售时间或当天预售期，请补填开抢时间。' };
  if (!fresh || !until || !/^\d{2}:\d{2}$/.test(stationTime) || `${fresh[1]}-${fresh[2]!.padStart(2,'0')}-${fresh[3]!.padStart(2,'0')}` !== today) return fallback;
  try {
    let year = Number(today.slice(0,4));
    if (Number(until[1]) < Number(today.slice(5,7))) year++;
    const lastDate = `${year}-${until[1]!.padStart(2,'0')}-${until[2]!.padStart(2,'0')}`;
    const span = (beijing(lastDate+'T00:00') - beijing(today+'T00:00')) / 86400000;
    if (span < 0 || span > 59) return fallback;
    const release = new Date(beijing(travelDate+'T00:00') - span*86400000 + 8*3600000).toISOString().slice(0,10);
    const startAt = release + 'T' + stationTime;
    beijing(startAt);
    return { checkedAt, source: saleSource, startAt, message: `官网当前起售时间 ${stationTime}，按当天 ${span+1} 天预售期推算；临时调整以官网为准。${beijing(startAt) <= now ? '该日期已到起售时间，保存后立即尝试。' : ''}` };
  } catch { return fallback; }
}
