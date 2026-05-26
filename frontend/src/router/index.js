import { createRouter, createWebHistory } from 'vue-router';
const AdminPage = () => import('../views/AdminPage.vue');

export const routes = [
  {
    path: '/',
    name: 'home',
  },
  {
    path: '/message-sender',
    redirect: '/lh',
  },
  {
    path: '/lh',
    name: 'admin',
    component: AdminPage,
    meta: { requiresAuth: true, layout: 'standalone' },
  },
  {
    path: '/directory',
    redirect: '/',
  },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
});

// 路由守卫已移除，密码验证由 AdminPage 组件内部处理

export default router;
