/**
 * 从项目模板新建项目的向导：模板选择复用共享的 ProjectTemplatePicker。
 *
 * 「空白项目」保留打开已有目录；模板页只负责 Tabs 外壳与弹窗生命周期。
 */

import { useState } from 'react'
import type { JSX } from 'react'
import { Button, Modal, Tabs, useOverlayState } from '@heroui/react'

import type { Translate } from '../locale.ts'
import type { ProjectTemplatesCall } from '../project-templates/remote.ts'
import {
  ProjectTemplatePicker, type TemplateCreatedProject, type TemplateCreatedResult,
} from './project-template-picker.tsx'

/** 创建成功后交给 App 的信息。 */
export type StarterCreatedProject = TemplateCreatedProject

/** 创建结果。 */
export type StarterCreatedResult = TemplateCreatedResult

/** 模板向导属性。 */
export interface ProjectStarterModalProps {
  readonly t: Translate
  readonly isOpen: boolean
  readonly onOpenChange: (open: boolean) => void
  /** 打开一个已有目录，作为空白项目。 */
  readonly onOpenExisting: () => void
  /** 模板释放成功后打开新项目；失败原因回显在创建面板里。 */
  readonly onCreated: (created: StarterCreatedProject) => Promise<StarterCreatedResult>
  /** 可选一元调用；测试注入假传输。 */
  readonly call?: ProjectTemplatesCall | undefined
}

/**
 * 项目模板向导。
 * @param props - 取词、开关状态、创建回调与可选调用注入。
 * @returns 向导弹窗。
 */
export function ProjectStarterModal(props: ProjectStarterModalProps): JSX.Element {
  const t = props.t
  const overlay = useOverlayState({ isOpen: props.isOpen, onOpenChange: props.onOpenChange })
  const [tab, setTab] = useState<'template' | 'blank'>('template')

  return (
    <Modal.Root state={overlay}>
      <Modal.Backdrop isDismissable variant="transparent" className="glass-modal-backdrop">
        <Modal.Container placement="center" size="lg" className="glass-modal">
          <Modal.Dialog className="glass-modal-panel starter-modal-panel" data-testid="project-starter-modal">
            <Modal.Header>
              <Modal.Heading>{t('starter.title')}</Modal.Heading>
              <Modal.CloseTrigger data-testid="starter-close" aria-label={t('starter.close')} />
            </Modal.Header>
            <Modal.Body>
              <Tabs
                selectedKey={tab}
                onSelectionChange={(key) => {
                  if (key === 'template' || key === 'blank') setTab(key)
                }}
                aria-label={t('starter.tabsLabel')}
              >
                <Tabs.ListContainer>
                  <Tabs.List aria-label={t('starter.tabsLabel')}>
                    <Tabs.Tab id="template" data-testid="starter-tab-template" className="relative z-10 whitespace-nowrap">
                      <Tabs.Indicator />
                      {t('starter.tabTemplate')}
                    </Tabs.Tab>
                    <Tabs.Tab id="blank" data-testid="starter-tab-blank" className="relative z-10 whitespace-nowrap">
                      <Tabs.Indicator />
                      {t('starter.tabBlank')}
                    </Tabs.Tab>
                  </Tabs.List>
                </Tabs.ListContainer>
              </Tabs>

              {tab === 'blank' ? (
                <div className="starter-blank" data-testid="starter-blank">
                  <p>{t('starter.blankDesc')}</p>
                  <Button
                    variant="secondary"
                    data-testid="starter-open-existing"
                    onPress={() => {
                      props.onOpenChange(false)
                      props.onOpenExisting()
                    }}
                  >
                    {t('starter.blankAction')}
                  </Button>
                </div>
              ) : (
                <ProjectTemplatePicker
                  t={t}
                  call={props.call}
                  onCreated={props.onCreated}
                  className="starter-picker-in-modal"
                />
              )}
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  )
}
