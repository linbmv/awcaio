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
          placeholder="请输入管理员密钥"
          @keyup.enter="login"
        />
      </div>
      <button @click="login" class="login-btn">登录</button>
    </div>

    <!-- 管理功能区域 -->
    <div v-else class="admin-section">
      <div class="admin-controls">
        <button @click="logout" class="logout-btn">退出登录</button>
      </div>

      <!-- 读经计划管理 -->
      <div class="content-section">
        <h3>读经计划管理</h3>
        <div class="form-group">
          <label>日期:</label>
          <input v-model="readingPlanDate" type="date" />
        </div>
        <div class="form-group">
          <label>章节:</label>
          <input v-model="readingPlanChapters" placeholder="如: 创世记1-2章, 马太福音1章" />
        </div>
        <div class="form-group">
          <label>完整内容:</label>
          <textarea
            v-model="readingPlanContent"
            placeholder="完整内容格式: ❤️2025读经计划❤️\n1月1日 (星期三)\n创世记1-2章\n马太福音1章"
            rows="4"
          ></textarea>
        </div>
        <button @click="saveReadingPlan" class="save-btn">保存读经计划</button>
        <button @click="getReadingPlan" class="get-btn">获取读经计划</button>
      </div>

      <!-- 圣徒日历管理 -->
      <div class="content-section">
        <h3>圣徒日历管理</h3>
        <div class="form-group">
          <label>日期:</label>
          <input v-model="calendarDate" type="date" />
        </div>
        <div class="form-group">
          <label>内容:</label>
          <textarea
            v-model="calendarContent"
            placeholder="圣徒日历内容"
            rows="4"
          ></textarea>
        </div>
        <button @click="saveCalendar" class="save-btn">保存圣徒日历</button>
        <button @click="getCalendar" class="get-btn">获取圣徒日历</button>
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

export default {
  name: 'AdminPanel',
  setup() {
    // 登录状态
    const isLoggedIn = ref(false);
    const adminSecret = ref('');

    // 读经计划管理
    const readingPlanDate = ref('');
    const readingPlanChapters = ref('');
    const readingPlanContent = ref('');

    // 圣徒日历管理
    const calendarDate = ref('');
    const calendarContent = ref('');

    // 批量导入
    const importType = ref('bible-reading-plans');
    const importData = ref('');

    // 消息提示
    const message = ref('');
    const messageType = ref('info'); // 'info', 'success', 'error'

    // 设置当前日期为默认值
    const today = new Date().toISOString().split('T')[0];
    readingPlanDate.value = today;
    calendarDate.value = today;

    const showMessage = (text, type = 'info') => {
      message.value = text;
      messageType.value = type;
      setTimeout(() => {
        message.value = '';
      }, 5000);
    };

    const login = () => {
      if (!adminSecret.value) {
        showMessage('请输入管理员密钥', 'error');
        return;
      }

      // 将密钥存储到localStorage（实际应用中应该更安全地处理）
      localStorage.setItem('adminSecret', adminSecret.value);
      isLoggedIn.value = true;
      showMessage('登录成功', 'success');
    };

    const logout = () => {
      localStorage.removeItem('adminSecret');
      isLoggedIn.value = false;
      adminSecret.value = '';
      showMessage('已退出登录', 'info');
    };

    const getAuthHeader = () => {
      const secret = localStorage.getItem('adminSecret');
      return {
        'Authorization': `Bearer ${secret}`,
        'Content-Type': 'application/json'
      };
    };

    const saveReadingPlan = async () => {
      try {
        const response = await fetch('http://localhost:3004/api/admin/content', {
          method: 'POST',
          headers: getAuthHeader(),
          body: JSON.stringify({
            type: 'bible-reading-plans',
            data: [{
              id: readingPlanDate.value,
              date: readingPlanDate.value,
              chapters: readingPlanChapters.split(',').map(c => c.trim()),
              content: readingPlanContent
            }]
          })
        });

        if (response.ok) {
          showMessage('读经计划保存成功', 'success');
        } else {
          const error = await response.json();
          showMessage(`保存失败: ${error.error}`, 'error');
        }
      } catch (error) {
        showMessage(`保存失败: ${error.message}`, 'error');
      }
    };

    const getReadingPlan = async () => {
      try {
        const response = await fetch(`http://localhost:3004/api/admin/content?type=bible-reading-plan&date=${readingPlanDate.value}`, {
          headers: getAuthHeader()
        });

        if (response.ok) {
          const data = await response.json();
          if (data && data.chapters && data.content) {
            readingPlanChapters.value = data.chapters.join(', ');
            readingPlanContent.value = data.content;
            showMessage('读经计划获取成功', 'success');
          } else {
            showMessage('未找到指定日期的读经计划', 'info');
          }
        } else {
          const error = await response.json();
          showMessage(`获取失败: ${error.error}`, 'error');
        }
      } catch (error) {
        showMessage(`获取失败: ${error.message}`, 'error');
      }
    };

    const saveCalendar = async () => {
      try {
        const response = await fetch('http://localhost:3004/api/admin/content', {
          method: 'POST',
          headers: getAuthHeader(),
          body: JSON.stringify({
            type: 'saint-calendar',
            data: [{
              id: calendarDate.value,
              date: calendarDate.value,
              content: calendarContent.value
            }]
          })
        });

        if (response.ok) {
          showMessage('圣徒日历保存成功', 'success');
        } else {
          const error = await response.json();
          showMessage(`保存失败: ${error.error}`, 'error');
        }
      } catch (error) {
        showMessage(`保存失败: ${error.message}`, 'error');
      }
    };

    const getCalendar = async () => {
      try {
        const response = await fetch(`http://localhost:3004/api/admin/content?type=saint-calendar&date=${calendarDate.value}`, {
          headers: getAuthHeader()
        });

        if (response.ok) {
          const data = await response.json();
          if (data && data.content) {
            calendarContent.value = data.content;
            showMessage('圣徒日历获取成功', 'success');
          } else {
            showMessage('未找到指定日期的圣徒日历', 'info');
          }
        } else {
          const error = await response.json();
          showMessage(`获取失败: ${error.error}`, 'error');
        }
      } catch (error) {
        showMessage(`获取失败: ${error.message}`, 'error');
      }
    };

    const bulkImport = async () => {
      try {
        const jsonData = JSON.parse(importData.value);

        const response = await fetch('http://localhost:3004/api/admin/content', {
          method: 'POST',
          headers: getAuthHeader(),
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

    // 检查是否已登录
    if (localStorage.getItem('adminSecret')) {
      isLoggedIn.value = true;
    }

    return {
      isLoggedIn,
      adminSecret,
      readingPlanDate,
      readingPlanChapters,
      readingPlanContent,
      calendarDate,
      calendarContent,
      importType,
      importData,
      message,
      messageType,
      login,
      logout,
      saveReadingPlan,
      getReadingPlan,
      saveCalendar,
      getCalendar,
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
</style>