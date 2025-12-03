<template>
  <div class="admin-panel">
    <h2>系统管理面板</h2>

    <!-- 登录区域 -->
    <div v-if="!isLoggedIn" class="login-section">
      <h3>管理员登录</h3>
      <div class="form-group">
        <label>管理员密钥:</label>
        <input
          v-model="adminSecret"
          type="password"
          placeholder="请输入管理员密钥 (默认: admin123)"
          @keyup.enter="login"
        />
      </div>
      <button @click="login" class="login-btn">登录</button>
      <p class="hint">提示: 默认管理员密钥为 admin123</p>
    </div>

    <!-- 管理功能区域 -->
    <div v-else class="admin-section">
      <div class="admin-controls">
        <button @click="logout" class="logout-btn">退出登录</button>
      </div>

      <!-- 定期消息管理 -->
      <div class="content-section">
        <ScheduledMessagesPanel :adminSecret="adminSecret" />
      </div>

      <!-- 圣徒日历查询 -->
      <div class="content-section">
        <h3>圣徒日历查询</h3>
        <div class="form-group">
          <label>日期:</label>
          <input v-model="queryDate" type="date" />
        </div>
        <button @click="querySaintCalendar" class="get-btn">查询圣徒日历</button>
        <div v-if="queriedCalendarContent" class="queried-content">
          <h4>查询结果:</h4>
          <p>{{ queriedCalendarContent }}</p>
        </div>
      </div>

      <!-- 批量导入 -->
      <div class="content-section">
        <h3>批量导入</h3>
        <div class="form-group">
          <label>导入类型:</label>
          <select v-model="importType">
            <option value="bible-reading-plans">读经计划</option>
            <option value="saint-calendar">圣徒日历</option>
          </select>
        </div>
        <div class="form-group">
          <label>JSON数据:</label>
          <textarea
            v-model="importData"
            placeholder="粘贴JSON格式的数据"
            rows="6"
          ></textarea>
        </div>
        <button @click="bulkImport" class="import-btn">批量导入</button>
      </div>


      <!-- 操作结果 -->
      <div v-if="message" class="message" :class="messageType">
        {{ message }}
      </div>
    </div>
  </div>
</template>

<script>
import { ref } from 'vue';
import ScheduledMessagesPanel from './ScheduledMessagesPanel.vue';
import { login as authLogin } from '../services/auth';
import { getAuthHeaders } from '../services/api';

export default {
  name: 'AdminPanel',
  components: {
    ScheduledMessagesPanel
  },
  setup() {
    // 登录状态
    const isLoggedIn = ref(false);
    const adminSecret = ref('');

    // 圣徒日历查询
    const queryDate = ref('');

    // 批量导入
    const importType = ref('bible-reading-plans');
    const importData = ref('');

    // 消息提示
    const message = ref('');
    const messageType = ref('info'); // 'info', 'success', 'error'

    // 查询结果
    const queriedCalendarContent = ref('');


    // 初始化日期为当前日期
    const initializeDates = () => {
      const today = new Date().toISOString().split('T')[0];
      queryDate.value = today;
    };

    // 自动加载当前日期的数据
    const loadCurrentData = async () => {
      // 现在只在登录时初始化日期
      if (isLoggedIn.value) {
        initializeDates();
      }
    };

    // 初始化日期
    initializeDates();

    const showMessage = (text, type = 'info') => {
      message.value = text;
      messageType.value = type;
      setTimeout(() => {
        message.value = '';
      }, 5000);
    };

    const login = async () => {
      if (!adminSecret.value) {
        showMessage('请输入管理员密钥', 'error');
        return;
      }

      try {
        await authLogin(adminSecret.value);
        localStorage.setItem('adminSecret', adminSecret.value); // 保存密钥用于自动登录检测
        isLoggedIn.value = true;
        showMessage('登录成功', 'success');
      } catch (error) {
        showMessage('登录失败: ' + error.message, 'error');
      }

      // 登录成功后自动加载当前日期的数据
      await loadCurrentData();
    };

    const logout = () => {
      localStorage.removeItem('adminSecret');
      isLoggedIn.value = false;
      adminSecret.value = '';
      showMessage('已退出登录', 'info');
    };



    const querySaintCalendar = async () => {
      try {
        if (!queryDate.value) {
          showMessage('请选择要查询的日期', 'error');
          return;
        }

        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/daily-plan?type=calendar&date=${queryDate.value}`, {
          headers: getAuthHeaders()
        });

        if (response.ok) {
          const data = await response.json();
          if (data && data.content) {
            const fullContent = data.content;
            queriedCalendarContent.value = fullContent;

            // 自动复制到剪贴板
            try {
              if (navigator.clipboard && window.isSecureContext) {
                await navigator.clipboard.writeText(fullContent);
                showMessage('圣徒日历查询成功并已复制到剪贴板', 'success');
              } else {
                // 对于非HTTPS环境，使用备用方法
                const textArea = document.createElement('textarea');
                textArea.value = fullContent;
                textArea.style.position = 'fixed';
                textArea.style.opacity = '0';
                document.body.appendChild(textArea);
                textArea.focus();
                textArea.select();
                document.execCommand('copy');
                document.body.removeChild(textArea);
                showMessage('圣徒日历查询成功并已复制到剪贴板', 'success');
              }
            } catch (clipboardError) {
              console.error('复制到剪贴板失败:', clipboardError);
              showMessage('圣徒日历查询成功，但复制到剪贴板失败', 'warning');
            }
          } else {
            queriedCalendarContent.value = '未找到指定日期的圣徒日历数据';
            showMessage('未找到数据', 'info');
          }
        } else {
          const error = await response.json();
          queriedCalendarContent.value = `查询失败: ${error.error || '未知错误'}`;
          showMessage(`查询失败: ${error.error || '未知错误'}`, 'error');
        }
      } catch (error) {
        queriedCalendarContent.value = `查询失败: ${error.message}`;
        showMessage(`查询失败: ${error.message}`, 'error');
      }
    };


    const bulkImport = async () => {
      try {
        const jsonData = JSON.parse(importData.value);

        // 如果数据中包含日期信息，确保使用当前日期（对于单个日期的更新）
        if (jsonData.length > 0 && jsonData[0].date) {
          initializeDates();
          // 更新数据中的日期为当前日期
          jsonData.forEach(item => {
            if (item.date) {
              item.date = queryDate.value; // 使用当前日期
              if (item.id) {
                item.id = queryDate.value;
              }
            }
          });
        }

        const baseURL = import.meta.env.VITE_API_BASE || '/api';
        const response = await fetch(`${baseURL}/admin/content`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...getAuthHeaders()
          },
          body: JSON.stringify({
            type: importType.value,
            data: jsonData
          })
        });

        if (response.ok) {
          showMessage('批量导入成功', 'success');
        } else {
          const error = await response.json();
          showMessage(`导入失败: ${error.error}`, 'error');
        }
      } catch (error) {
        showMessage(`导入失败: ${error.message}`, 'error');
      }
    };

    // 检查是否已登录(通过JWT token判断)
    const checkAutoLogin = async () => {
      const token = localStorage.getItem('adminAccessToken');
      const savedSecret = localStorage.getItem('adminSecret');
      if (token && savedSecret) {
        adminSecret.value = savedSecret;
        isLoggedIn.value = true;
        await loadCurrentData();
      }
    };
    checkAutoLogin();

    return {
      isLoggedIn,
      adminSecret,
      queryDate,
      queriedCalendarContent,
      importType,
      importData,
      message,
      messageType,
      login,
      logout,
      querySaintCalendar,
      bulkImport,
      showMessage
    };
  }
};
</script>

<style scoped>
.admin-panel {
  max-width: 800px;
  margin: 0 auto;
  padding: 20px;
  font-family: Arial, sans-serif;
}

.admin-panel h2 {
  text-align: center;
  color: #2c3e50;
  margin-bottom: 30px;
}

.login-section {
  background: #f8f9fa;
  padding: 30px;
  border-radius: 8px;
  text-align: center;
}

.hint {
  margin-top: 10px;
  font-size: 14px;
  color: #666;
  font-style: italic;
}

.form-group {
  margin-bottom: 15px;
  text-align: left;
}

.form-group label {
  display: block;
  margin-bottom: 5px;
  font-weight: bold;
  color: #2c3e50;
}

.form-group input,
.form-group textarea,
.form-group select {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
  box-sizing: border-box;
}

.form-group textarea {
  resize: vertical;
  min-height: 80px;
}

.login-btn, .logout-btn, .save-btn, .get-btn, .import-btn {
  padding: 10px 20px;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 14px;
  margin-right: 10px;
  margin-bottom: 10px;
}

.login-btn, .save-btn {
  background: #3498db;
  color: white;
}

.logout-btn {
  background: #e74c3c;
  color: white;
}

.get-btn {
  background: #2ecc71;
  color: white;
}

.import-btn {
  background: #f39c12;
  color: white;
}

.login-btn:hover, .logout-btn:hover, .save-btn:hover, .get-btn:hover, .import-btn:hover {
  opacity: 0.9;
}

.admin-section {
  background: #f8f9fa;
  padding: 20px;
  border-radius: 8px;
}

.admin-controls {
  text-align: right;
  margin-bottom: 20px;
}

.content-section {
  background: white;
  padding: 20px;
  margin-bottom: 20px;
  border-radius: 8px;
  border: 1px solid #eee;
}

.content-section h3 {
  margin-top: 0;
  color: #2c3e50;
  border-bottom: 2px solid #3498db;
  padding-bottom: 10px;
}

.message {
  padding: 10px;
  border-radius: 4px;
  margin-top: 15px;
  text-align: center;
}

.message.info {
  background: #d1ecf1;
  color: #0c5460;
  border: 1px solid #bee5eb;
}

.message.success {
  background: #d4edda;
  color: #155724;
  border: 1px solid #c3e6cb;
}

.message.error {
  background: #f8d7da;
  color: #721c24;
  border: 1px solid #f5c6cb;
}

.message.warning {
  background: #fff3cd;
  color: #856404;
  border: 1px solid #ffeaa7;
}

</style>