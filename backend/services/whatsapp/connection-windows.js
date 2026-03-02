// 连接窗口工具：判断当前时间是否在激活窗口内，计算下一个窗口
// 窗口配置与 server.js scheduleConnectionWindows 保持同步

const WINDOWS = [
  { connectAt: '3:50', disconnectAt: '4:30' },
  { connectAt: '9:50', disconnectAt: '10:20' },
  { connectAt: '22:30', disconnectAt: '23:30' },
];

const TIMEZONE = process.env.TIMEZONE || 'Asia/Shanghai';

function nowMinutes() {
  const now = new Date();
  const local = new Date(now.toLocaleString('en-US', { timeZone: TIMEZONE }));
  return local.getHours() * 60 + local.getMinutes();
}

function parseHM(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function isInConnectionWindow() {
  const cur = nowMinutes();
  return WINDOWS.some(w => {
    const start = parseHM(w.connectAt);
    const end = parseHM(w.disconnectAt);
    if (start <= end) return cur >= start && cur < end;
    // 跨午夜
    return cur >= start || cur < end;
  });
}

export function nextWindowInfo() {
  const cur = nowMinutes();
  let minDiff = Infinity;
  let nextWindow = null;

  for (const w of WINDOWS) {
    const start = parseHM(w.connectAt);
    let diff = start - cur;
    if (diff <= 0) diff += 24 * 60;
    if (diff < minDiff) {
      minDiff = diff;
      nextWindow = w;
    }
  }

  const hh = String(Math.floor(minDiff / 60)).padStart(2, '0');
  const mm = String(minDiff % 60).padStart(2, '0');
  return {
    connectAt: nextWindow.connectAt,
    disconnectAt: nextWindow.disconnectAt,
    inMinutes: minDiff,
    display: `${hh}:${mm} 后 (窗口 ${nextWindow.connectAt}–${nextWindow.disconnectAt})`,
  };
}
