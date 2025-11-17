/**
 * 调试器调度服务测试脚本
 */

import debugScheduler from '../backend/debug-scheduler.js';

console.log('🧪 开始测试调试器调度服务\n');

// 测试1：打印当前状态
console.log('测试1：打印当前状态');
debugScheduler.printStatus();

// 测试2：检查是否应该启用调试
console.log('\n测试2：检查当前时段');
const { enabled, schedule } = debugScheduler.shouldEnableDebug();
console.log(`应该启用调试: ${enabled ? '是' : '否'}`);
if (schedule) {
  console.log(`时段: ${schedule.start} - ${schedule.end}`);
  console.log(`原因: ${schedule.reason}`);
  console.log(`优先级: ${schedule.priority}`);
}

// 测试3：获取下一个调试时段
console.log('\n测试3：获取下一个调试时段');
const next = debugScheduler.getNextSchedule();
if (next) {
  console.log(`下一时段: ${next.schedule.reason}`);
  console.log(`开始时间: ${next.schedule.start}`);
  console.log(`距离开始: ${next.timeUntil}`);
}

// 测试4：手动启用/禁用
console.log('\n测试4：手动启用调试');
debugScheduler.enableDebug({
  reason: '测试手动启用',
  start: 'N/A',
  end: 'N/A',
  priority: 'manual'
});

console.log('\n等待3秒...');
await new Promise(resolve => setTimeout(resolve, 3000));

console.log('\n测试5：手动禁用调试');
debugScheduler.disableDebug();

// 测试6：时间解析
console.log('\n测试6：时间解析测试');
const testTimes = ['03:45', '09:50', '20:50', '00:25'];
for (const time of testTimes) {
  const minutes = debugScheduler.parseTime(time);
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  console.log(`${time} => ${minutes}分钟 (${hours}:${mins.toString().padStart(2, '0')})`);
}

// 测试7：跨午夜时段检测
console.log('\n测试7：跨午夜时段检测');
const currentMinutes = debugScheduler.getCurrentMinutes();
console.log(`当前时间: ${Math.floor(currentMinutes / 60)}:${(currentMinutes % 60).toString().padStart(2, '0')}`);

// 模拟不同时间点
const testPoints = [
  { hour: 3, minute: 50, desc: '凌晨3:50（应在03:45-04:15内）' },
  { hour: 10, minute: 0, desc: '上午10:00（应在09:45-10:25内）' },
  { hour: 22, minute: 30, desc: '晚上22:30（应在20:50-00:25内）' },
  { hour: 0, minute: 10, desc: '凌晨0:10（应在20:50-00:25内）' },
  { hour: 12, minute: 0, desc: '中午12:00（不应在任何时段内）' }
];

for (const point of testPoints) {
  const testMinutes = point.hour * 60 + point.minute;
  let inSchedule = false;
  let matchedSchedule = null;

  for (const schedule of [...debugScheduler.criticalSchedules, ...debugScheduler.optionalSchedules]) {
    const startMinutes = debugScheduler.parseTime(schedule.start);
    let endMinutes = debugScheduler.parseTime(schedule.end);

    if (endMinutes < startMinutes) {
      // 跨午夜
      if (testMinutes >= startMinutes || testMinutes <= endMinutes) {
        inSchedule = true;
        matchedSchedule = schedule;
        break;
      }
    } else {
      if (testMinutes >= startMinutes && testMinutes <= endMinutes) {
        inSchedule = true;
        matchedSchedule = schedule;
        break;
      }
    }
  }

  console.log(`${point.desc}: ${inSchedule ? '✅ 在调试时段内' : '❌ 不在调试时段内'}`);
  if (matchedSchedule) {
    console.log(`  匹配时段: ${matchedSchedule.reason}`);
  }
}

console.log('\n✅ 所有测试完成');
