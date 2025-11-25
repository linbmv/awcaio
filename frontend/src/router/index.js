import { createRouter, createWebHistory } from 'vue-router';
const MessageSender = () => import('../views/MessageSender.vue');
const AdminPage = () => import('../views/AdminPage.vue');

const routes = [
  {
    path: '/',
    redirect: '/message-sender',
  },
  {
    path: '/message-sender',
    name: 'message-sender',
    component: MessageSender,
  },
  {
    path: '/lh',
    name: 'admin',
    component: AdminPage,
    meta: { requiresAuth: true, layout: 'standalone' },
  },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
});

// 路由守卫已移除，密码验证由 AdminPage 组件内部处理

export default router;
