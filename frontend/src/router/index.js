import { createRouter, createWebHistory } from 'vue-router';
import MessageSender from '../views/MessageSender.vue';

const routes = [
  {
    path: '/message-sender',
    name: 'message-sender',
    component: MessageSender,
  },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
});

export default router;
