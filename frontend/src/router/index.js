import { createRouter, createWebHistory } from 'vue-router';
const MessageSender = () => import('../views/MessageSender.vue');
const AdminPage = () => import('../views/AdminPage.vue');

const routes = [
  {
    path: '/message-sender',
    name: 'message-sender',
    component: MessageSender,
  },
  {
    path: '/admin',
    name: 'admin',
    component: AdminPage,
    meta: { requiresAuth: true, layout: 'standalone' },
  },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
});

// 添加全局前置守卫进行认证检查
router.beforeEach((to, from, next) => {
  if (to.meta.requiresAuth) {
    const token = localStorage.getItem('appPassword');
    if (!token) return next('/');
  }
  next();
});

export default router;
