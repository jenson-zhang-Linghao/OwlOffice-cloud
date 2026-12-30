import { RequestCenter } from '../Requests'
import { Modal } from '../ui'
import type { Space } from '../core'
import { useState } from 'react'
import './demo.css'

export function DemoTeam({
  space,
  initial,
  close,
  refresh,
  owner,
}: {
  space: Space
  initial: string
  close: () => void
  refresh: () => Promise<unknown>
  owner: string
}) {
  const [members, show] = useState(initial === 'members')
  return (
    <Modal title={space.name + ' · 示例团队'} close={close}>
      <div className="demo-team stack">
        <div className="request-actions">
          <button className="small-button" aria-pressed={members} onClick={() => show(true)}>
            团队成员
          </button>
          <button className="small-button" aria-pressed={!members} onClick={() => show(false)}>
            权限审批
          </button>
        </div>
        {members ? (
          <>
            {[
              [owner, '所有者'],
              ['林晓', '编辑者 · 产品部 · 评审组'],
              ['陈晨', '编辑者 · 设计部 · 评审组'],
            ].map(([name, role], i) => (
              <div key={i} className="member-row">
                <div className="team-name">
                  <strong>{name}</strong>
                  <small>{role}</small>
                </div>
              </div>
            ))}
            <p>在团队文件的「更多操作」中设置权限，或切换到「权限审批」体验临时授权与回收。</p>
          </>
        ) : (
          <RequestCenter
            space={space.id}
            manage
            initialMine={initial === 'myRequests'}
            initialAudit={initial === 'permissionAudit'}
            refresh={refresh}
          />
        )}
        <p>成员和权限均为本机模拟，操作不会通知他人或对外分享文件。</p>
      </div>
    </Modal>
  )
}
export function DemoHelp({ reset, review }: { reset: () => void; review: () => void }) {
  return (
    <div className="stack">
      <p>
        文件和修改仅保存在当前浏览器。清除网站数据或退出无痕浏览会丢失修改，请及时下载。建议使用示例文件，避免导入敏感资料。
      </p>
      <p>试试编辑「产品需求文档 V2.0」，用编辑器自带的保存按钮保存，再回到工作台重新打开。</p>
      <p>团队成员为模拟数据。真实邀请、外链、实时协作和联网助手需要自托管服务。</p>
      <button className="primary" onClick={review}>
        体验权限审批
      </button>
      <a href="https://jenson-zhang-linghao.github.io/OwlOffice-notion/" target="_blank" rel="noopener">
        打开独立协同文档演示 ↗
      </a>
      <a href="https://github.com/jenson-zhang-Linghao/OwlOffice-cloud" target="_blank" rel="noopener">
        查看代码与部署说明 ↗
      </a>
      <button className="danger" onClick={reset}>
        重置示例空间
      </button>
    </div>
  )
}
