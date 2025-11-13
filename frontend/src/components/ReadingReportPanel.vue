<template>
  <div class="reading-report-panel">
    <h3>读经报告自动识别</h3>

    <div class="status-section">
      <div class="status-item">
        <label>功能状态：</label>
        <span :class="config.enabled ? 'status-enabled' : 'status-disabled'">
          {{ config.enabled ? '已启用' : '已禁用' }}
        </span>
        <button @click="toggleEnabled" class="btn-toggle">
          {{ config.enabled ? '禁用' : '启用' }}
        </button>
      </div>
    </div>

    <div class="form-group">
      <label>监听群组：</label>
      <div class="groups-list">
        <div v-for="(group, index) in config.monitoredGroups" :key="index" class="group-item">
          <input v-model="config.monitoredGroups[index]" type="text" placeholder="群组ID或 ${WHATSAPP_GROUP_1}" />
          <button @click="removeGroup(index)" class="btn-remove">删除</button>
        </div>
        <button @click="addGroup" class="btn-add-small">+ 添加群组</button>
      </div>
    </div>

    <div class="form-group">
      <label>识别关键词：</label>
      <div class="keywords-list">
        <div v-for="(keyword, index) in config.keywords" :key="index" class="keyword-item">
          <input v-model="config.keywords[index]" type="text" placeholder="例如：读经完成" />
          <button @click="removeKeyword(index)" class="btn-remove">删除</button>
        </div>
        <button @click="addKeyword" class="btn-add-small">+ 添加关键词</button>
      </div>
    </div>

    <div class="info-section">
      <h4>支持的报告格式：</h4>
      <ul>
        <li>读经完成 - 自己报告当天</li>
        <li>2日读经完成 - 自己报告多天</li>
        <li>李四读经完成 - 代他人报告</li>
        <li>王五3日读经完成 - 代他人报告多天</li>
      </ul>
    </div>

    <div class="actions">
      <button @click="saveConfig" class="btn-save">保存配置</button>
    </div>
  </div>
</template>

<script>
export default {
  name: 'ReadingReportPanel',
  props: {
    adminSecret: {
      type: String,
      required: true
    }
  },
  data() {
    return {
      config: {
        enabled: true,
        monitoredGroups: [],
        keywords: ['读经完成', '日读经完成']
      }
    };
  },
  mounted() {
    this.loadConfig();
  },
  methods: {
    async loadConfig() {
      try {
        const response = await fetch('/api/reading-report-config', {
          headers: {
            'Authorization': `Bearer ${this.adminSecret}`
          }
        });
        const data = await response.json();
        this.config = data;
      } catch (error) {
        alert('加载配置失败：' + error.message);
      }
    },
    async toggleEnabled() {
      this.config.enabled = !this.config.enabled;
      await this.saveConfig();
    },
    addGroup() {
      this.config.monitoredGroups.push('');
    },
    removeGroup(index) {
      this.config.monitoredGroups.splice(index, 1);
    },
    addKeyword() {
      this.config.keywords.push('');
    },
    removeKeyword(index) {
      this.config.keywords.splice(index, 1);
    },
    async saveConfig() {
      try {
        const response = await fetch('/api/reading-report-config', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.adminSecret}`
          },
          body: JSON.stringify(this.config)
        });

        if (response.ok) {
          alert('配置已保存');
        } else {
          alert('保存失败');
        }
      } catch (error) {
        alert('保存失败：' + error.message);
      }
    }
  }
};
</script>

<style scoped>
.reading-report-panel {
  padding: 20px;
}

.status-section {
  margin-bottom: 20px;
  padding: 15px;
  background: #f8f9fa;
  border-radius: 8px;
}

.status-item {
  display: flex;
  align-items: center;
  gap: 10px;
}

.status-enabled {
  color: #4CAF50;
  font-weight: bold;
}

.status-disabled {
  color: #f44336;
  font-weight: bold;
}

.btn-toggle {
  padding: 5px 15px;
  background: #2196F3;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
}

.form-group {
  margin-bottom: 20px;
}

.form-group label {
  display: block;
  margin-bottom: 10px;
  font-weight: bold;
}

.groups-list,
.keywords-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.group-item,
.keyword-item {
  display: flex;
  gap: 10px;
}

.group-item input,
.keyword-item input {
  flex: 1;
  padding: 8px;
  border: 1px solid #ddd;
  border-radius: 4px;
}

.btn-remove {
  padding: 8px 15px;
  background: #f44336;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
}

.btn-add-small {
  padding: 8px 15px;
  background: #4CAF50;
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  align-self: flex-start;
}

.info-section {
  margin: 20px 0;
  padding: 15px;
  background: #e3f2fd;
  border-radius: 8px;
}

.info-section h4 {
  margin-top: 0;
}

.info-section ul {
  margin: 10px 0;
  padding-left: 20px;
}

.info-section li {
  margin: 5px 0;
}

.actions {
  margin-top: 20px;
}

.btn-save {
  width: 100%;
  padding: 12px;
  background: #4CAF50;
  color: white;
  border: none;
  border-radius: 8px;
  cursor: pointer;
  font-size: 16px;
}

.btn-save:hover {
  background: #45a049;
}
</style>
