import { createRouter, createWebHistory } from 'vue-router';
const AdminPage = () => import('../views/AdminPage.vue');
const DirectoryPage = () => import('../views/DirectoryPage.vue');

const routes = [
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
    name: 'directory',
    component: DirectoryPage,
    meta: { requiresAuth: true, layout: 'standalone' },
  },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
});

// 路由守卫已移除，密码验证由 AdminPage 组件内部处理

export default router;
