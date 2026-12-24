import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
export function startTurn(dir) {
  const secret = randomBytes(32).toString('hex')

  const relay = '127.0.0.1:3723'
  const config = dir + '/turn.conf'

  writeFileSync(
    config,
    `listening-ip=127.0.0.1
relay-ip=127.0.0.1
listening-port=3723
min-port=49300
max-port=49350
no-tls
no-dtls
no-cli
no-tcp-relay
no-multicast-peers
allow-loopback-peers
denied-peer-ip=0.0.0.0-255.255.255.255
allowed-peer-ip=127.0.0.1
realm=localhost
use-auth-secret
static-auth-secret=${secret}
pidfile=${dir}/turn.pid
userdb=${dir}/turn.db
log-file=${dir}/turn.log
relay-threads=1
`,
    { mode: 0o600 },
  )
  const turn = spawn(process.env.TURNSERVER || 'turnserver', ['-c', config], {
    cwd: dir,
    stdio: 'ignore',
  })

  return {
    turn,
    options: {
      STUN_URL: 'stun:' + relay,
      TURN_URL:
        'turn:' + relay + '?transport=udp,turn:' + relay + '?transport=tcp',
      TURN_SECRET: secret,
    },
  }
}
