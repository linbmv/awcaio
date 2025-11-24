/**
 * @file tests/frontend/components/UserCard.spec.ts
 */
import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import UserCard from '../../../frontend/src/components/UserCard.vue';

// Mock user data
const mockUser = {
  id: '1',
  name: 'Alice',
  isRead: false,
  unreadDays: 3,
  frozen: false
};

const factory = (props?: Partial<typeof mockUser>) => mount(UserCard, {
  props: { user: { ...mockUser, ...props } }
});

describe('UserCard.vue', () => {
  it('renders user information correctly', () => {
    const wrapper = factory();
    expect(wrapper.text()).toContain('Alice');
    expect(wrapper.text()).toContain('3');
  });

  it('emits state-change when clicked', async () => {
    const wrapper = factory();
    await wrapper.find('.card').trigger('click');
    expect(wrapper.emitted()['state-change']).toBeTruthy();
    expect(wrapper.emitted()['state-change'][0]).toEqual([mockUser]);
  });

  it('shows read status when isRead is true', () => {
    const wrapper = factory({ isRead: true, unreadDays: 0 });
    expect(wrapper.find('.read-status').exists()).toBe(true);
    expect(wrapper.text()).toContain('已读');
  });

  it('shows unread days when isRead is false', () => {
    const wrapper = factory({ isRead: false, unreadDays: 5 });
    expect(wrapper.text()).toContain('5天');
  });

  it('shows frozen label when frozen is true', () => {
    const wrapper = factory({ frozen: true });
    expect(wrapper.find('.frozen-label').exists()).toBe(true);
    expect(wrapper.text()).toContain('冻结');
  });

  it('prevents state-change when frozen', async () => {
    const wrapper = factory({ frozen: true });
    await wrapper.find('.card').trigger('click');
    expect(wrapper.emitted()['state-change']).toBeFalsy();
  });

  it('applies correct CSS classes based on status', () => {
    const wrapper = factory({ isRead: false, frozen: false });
    expect(wrapper.find('.card').classes()).toContain('unread');
    expect(wrapper.find('.card').classes()).not.toContain('frozen');
  });

  it('applies frozen CSS class when frozen', () => {
    const wrapper = factory({ frozen: true });
    expect(wrapper.find('.card').classes()).toContain('frozen');
  });

  it('displays user ID as data attribute', () => {
    const wrapper = factory();
    expect(wrapper.find('.card').attributes('data-user-id')).toBe('1');
  });
});