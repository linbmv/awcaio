// 极简服务注册表，替代 global.* 全局变量耦合
// 服务在 server.js 中异步初始化后注册，消费者按需获取

const services = new Map();

export const registry = {
  set(name, instance) {
    services.set(name, instance);
  },
  get(name) {
    return services.get(name);
  },
  has(name) {
    return services.has(name);
  },
  delete(name) {
    return services.delete(name);
  },
  clear() {
    services.clear();
  },
};

// 测试辅助：仅用于测试隔离，避免跨用例状态污染
export function __resetRegistryForTests() {
  services.clear();
}
