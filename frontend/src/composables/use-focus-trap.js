// frontend/src/composables/use-focus-trap.js
// 模态对话框焦点陷阱：监听 Tab 与 Shift+Tab，让焦点在可聚焦元素列表中循环
import { watch, nextTick } from 'vue';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]'
].join(',');

function collectFocusable(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR))
    .filter(el => !el.hasAttribute('aria-hidden') && el.offsetParent !== null);
}

// 用法：useFocusTrap(activeRef, containerRef)
// activeRef: 控制模态是否打开的 ref（true 时启用陷阱）
// containerRef: 模态根 DOM 元素的 ref
export function useFocusTrap(activeRef, containerRef) {
  let previouslyFocused = null;

  const handleKeydown = (event) => {
    if (event.key !== 'Tab') return;
    const container = containerRef.value;
    if (!container) return;
    const focusable = collectFocusable(container);
    if (focusable.length === 0) {
      event.preventDefault();
      container.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !container.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  watch(activeRef, async (isActive) => {
    if (isActive) {
      previouslyFocused = document.activeElement;
      await nextTick();
      const container = containerRef.value;
      if (container) {
        const focusable = collectFocusable(container);
        (focusable[0] || container).focus();
      }
      document.addEventListener('keydown', handleKeydown);
    } else {
      document.removeEventListener('keydown', handleKeydown);
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        previouslyFocused.focus();
        previouslyFocused = null;
      }
    }
  });
}
