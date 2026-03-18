// 发送工作流 composable：群组选择、消息发送
import { ref } from 'vue';
import { getAuthHeaders } from '../services/api';

export function useSendWorkflow(baseURL) {
  const groups = ref([]);
  const selectedGroupIds = ref([]);
  const messageToSend = ref('');

  const loadGroups = async () => {
    try {
      const res = await fetch(`${baseURL}/whatsapp/contacts`, {
        headers: getAuthHeaders()
      });
      const data = await res.json();
      groups.value = data.groups || [];
    } catch (e) {
      console.error('加载群组失败:', e);
      groups.value = [];
    }
  };

  const sendMessageToGroups = async (selectedTemplateRef) => {
    try {
      if (selectedGroupIds.value.length === 0 || !messageToSend.value.trim()) {
        alert('请选择接收者并输入消息内容');
        return;
      }

      const total = selectedGroupIds.value.length;
      const messageContent = messageToSend.value;
      const recipients = [...selectedGroupIds.value];

      messageToSend.value = '';
      selectedGroupIds.value = [];
      if (selectedTemplateRef) selectedTemplateRef.value = '';

      console.log(`开始后台发送消息到 ${total} 个接收者...`);

      (async () => {
        let success = 0, fail = 0;
        const BATCH_SIZE = 5;

        const phoneNumbers = JSON.parse(localStorage.getItem('contactPhoneNumbers') || '{}');

        for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
          const batch = recipients.slice(i, i + BATCH_SIZE);
          const promises = batch.map(async (gid) => {
            try {
              let targetJid = gid;
              if (gid.includes('@lid') && phoneNumbers[gid]) {
                targetJid = `${phoneNumbers[gid]}@s.whatsapp.net`;
                console.log(`🔄 使用标准JID: ${gid} -> ${targetJid}`);
              }

              const headers = {
                ...getAuthHeaders(),
                'Content-Type': 'application/json'
              };

              const resp = await fetch(`${baseURL}/whatsapp/send`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ to: targetJid, message: messageContent })
              });
              return resp.ok;
            } catch {
              return false;
            }
          });

          const results = await Promise.all(promises);
          success += results.filter(r => r).length;
          fail += results.filter(r => !r).length;

          console.log(`发送进度: ${success + fail}/${total} (成功: ${success}, 失败: ${fail})`);

          if (i + BATCH_SIZE < recipients.length) {
            await new Promise(r => setTimeout(r, 500));
          }
        }

        console.log(`✅ 发送完成！成功: ${success}, 失败: ${fail}`);
      })();

    } catch (e) {
      console.error('发送失败:', e);
    }
  };

  return {
    groups,
    selectedGroupIds,
    messageToSend,
    loadGroups,
    sendMessageToGroups,
  };
}
