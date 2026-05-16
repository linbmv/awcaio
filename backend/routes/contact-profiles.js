import express, { Router } from 'express';
import { requireAssistantAuth } from '../middleware/auth.js';
import {
  getContactProfileBundle,
  upsertProfile,
  addRelationship,
  deleteRelationship,
  saveContactPhoto,
  getContactPhoto,
  deleteContactPhoto,
} from '../repositories/contact-profiles-repository.js';

function handleRouteError(res, error, fallbackMessage) {
  const status = Number(error?.statusCode || error?.status || 500);
  res.status(status).json({ error: status >= 500 ? fallbackMessage : error.message, message: error.message });
}

async function listAllContacts(db) {
  const data = await db.readContacts();
  return Array.isArray(data?.contacts) ? data.contacts : [];
}

async function requireContact(db, contactId) {
  const contact = await db.getContactById(contactId);
  if (!contact) {
    const error = new Error('联系人不存在');
    error.statusCode = 404;
    throw error;
  }
  return contact;
}

export function buildContactProfilesRouter({ db }) {
  const router = Router();
  const photoParser = express.raw({
    type: ['image/jpeg', 'image/png', 'image/webp'],
    limit: '2mb',
  });

  router.get('/:id/profile', requireAssistantAuth, async (req, res) => {
    try {
      await requireContact(db, req.params.id);
      const contacts = await listAllContacts(db);
      const bundle = await getContactProfileBundle(req.params.id, contacts);
      res.json(bundle);
    } catch (error) {
      handleRouteError(res, error, '获取联系人详情失败');
    }
  });

  router.put('/:id/profile', requireAssistantAuth, async (req, res) => {
    try {
      await requireContact(db, req.params.id);
      const profile = await upsertProfile(req.params.id, req.body || {});
      res.json({ profile });
    } catch (error) {
      handleRouteError(res, error, '保存联系人详情失败');
    }
  });

  router.get('/:id/relationships', requireAssistantAuth, async (req, res) => {
    try {
      await requireContact(db, req.params.id);
      const contacts = await listAllContacts(db);
      const bundle = await getContactProfileBundle(req.params.id, contacts);
      res.json({ relationships: bundle.relationships });
    } catch (error) {
      handleRouteError(res, error, '获取联系人关系失败');
    }
  });

  router.post('/:id/relationships', requireAssistantAuth, async (req, res) => {
    try {
      await requireContact(db, req.params.id);
      const contacts = await listAllContacts(db);
      const relationship = await addRelationship(req.params.id, req.body || {}, contacts);
      const bundle = await getContactProfileBundle(req.params.id, contacts);
      res.status(201).json({ relationship, relationships: bundle.relationships });
    } catch (error) {
      handleRouteError(res, error, '新增联系人关系失败');
    }
  });

  router.delete('/:id/relationships/:relationshipId', requireAssistantAuth, async (req, res) => {
    try {
      await requireContact(db, req.params.id);
      const result = await deleteRelationship(req.params.id, req.params.relationshipId);
      if (!result) return res.status(404).json({ error: '联系人关系不存在' });
      res.json(result);
    } catch (error) {
      handleRouteError(res, error, '删除联系人关系失败');
    }
  });

  router.post('/:id/photo', requireAssistantAuth, photoParser, async (req, res) => {
    try {
      await requireContact(db, req.params.id);
      const photo = await saveContactPhoto(req.params.id, req.body, req.headers['content-type']);
      res.json({ photo });
    } catch (error) {
      handleRouteError(res, error, '上传联系人照片失败');
    }
  });

  router.get('/:id/photo', requireAssistantAuth, async (req, res) => {
    try {
      await requireContact(db, req.params.id);
      const photo = await getContactPhoto(req.params.id);
      if (!photo) return res.status(404).json({ error: '联系人照片不存在' });
      res.setHeader('Content-Type', photo.mimeType);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(photo.buffer);
    } catch (error) {
      handleRouteError(res, error, '获取联系人照片失败');
    }
  });

  router.delete('/:id/photo', requireAssistantAuth, async (req, res) => {
    try {
      await requireContact(db, req.params.id);
      const photo = await deleteContactPhoto(req.params.id);
      res.json({ photo });
    } catch (error) {
      handleRouteError(res, error, '删除联系人照片失败');
    }
  });

  return router;
}
