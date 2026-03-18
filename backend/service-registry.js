// 极简服务注册表，替代 global.* 全局变量耦合
// 服务在 server.js 中异步初始化后注册，消费者按需获取

const services = new Map();

export const registry = {
  set(name, instance) { services.set(name, instance); },
  get(name) { return services.get(name); },
  has(name) { return services.has(name); },
};
