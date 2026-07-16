import fs from 'node:fs/promises'
import path from 'node:path'

const ROOT = process.cwd()

async function read(file) {
  return fs.readFile(path.join(ROOT, file), 'utf8')
}

describe('Docker non-root deployment contract', () => {
  test('runtime image declares the fixed non-root user after privileged build steps', async () => {
    const source = await read('Dockerfile')
    const userIndex = source.indexOf('USER nextjs:nodejs')

    expect(userIndex).toBeGreaterThan(source.indexOf('RUN chmod 755 /usr/local/bin/docker-entrypoint.sh'))
    expect(userIndex).toBeLessThan(source.indexOf('ENTRYPOINT ["docker-entrypoint.sh"]'))
    expect(source).toContain('adduser -S nextjs -u 1001 -G nodejs')
  })

  test('compose uses a one-shot root init and a capability-free uid 1001 app', async () => {
    const source = await read('docker-compose.yaml')
    const initBlock = source.slice(source.indexOf('permissions-init:'), source.indexOf('\n  app:'))
    const appBlock = source.slice(source.indexOf('\n  app:'))

    expect(initBlock).toContain('user: "0:0"')
    expect(initBlock).toContain('/usr/local/bin/docker-init-permissions.sh')
    expect(initBlock).toContain('- CHOWN')
    expect(appBlock).toContain('user: "1001:1001"')
    expect(appBlock).toContain('condition: service_completed_successfully')
    expect(appBlock).toContain('cap_drop:\n      - ALL')
    expect(appBlock).not.toContain('cap_add:')
  })

  test('runtime entrypoint only validates mounts while init owns permission mutation', async () => {
    const runtimeEntrypoint = await read('docker-entrypoint.sh')
    const permissionInit = await read('docker-init-permissions.sh')

    expect(runtimeEntrypoint).toContain('umask 027')
    expect(runtimeEntrypoint).toContain('[ ! -w "$dir" ]')
    expect(runtimeEntrypoint).not.toMatch(/\b(chown|chmod)\b/)

    expect(permissionInit).toContain('chown -R "$APP_UID:$APP_GID"')
    expect(permissionInit).toContain('chmod 0700 /app/whatsapp_auth')
    expect(permissionInit).toContain('chmod 0600 /app/data/api-tokens.json')
    expect(permissionInit).toContain('必须是非 0 正整数')
  })

  test('CI blocks image publishing on the executable Docker smoke', async () => {
    const workflow = await read('.github/workflows/docker.yml')
    const smokeScript = await read('scripts/docker-nonroot-smoke.sh')

    expect(workflow).toContain('docker-smoke:')
    expect(workflow).toContain('run: npm run smoke:docker-nonroot')
    expect(workflow).toContain('needs: [validate, docker-smoke]')
    expect(smokeScript).toContain('test "$(id -u)" = "1001"')
    expect(smokeScript).toContain('test "$(stat -c %a /app/whatsapp_auth)" = "700"')
    expect(smokeScript).toContain('touch "$dir/.nonroot-smoke"')
  })
})
