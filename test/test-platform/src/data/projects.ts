import type { ProjectConfig } from '@/types'

// 文档第 4 节示例：两个项目通过配置接入，平台不为项目写死流程
export const projects: ProjectConfig[] = [
  {
    id: 'mall-A',
    name: '商城 A',
    environments: ['test', 'staging'],
    c_side: {
      type: 'miniapp',
      api_base: 'https://c.example.test',
      test_account: 'c_user_001',
    },
    b_side: {
      type: 'web_admin',
      url: 'https://admin.example.test',
      test_accounts: {
        admin: 'admin_001',
        operator: 'operator_001',
        finance: 'finance_001',
        readonly: 'readonly_001',
      },
    },
    business_objects: [
      {
        name: 'order',
        c_side: 'miniapp',
        b_side: 'web_admin',
        fields: ['order_id', 'user_id', 'amount', 'status', 'created_at'],
        state_machine: ['CREATED', 'PAID', 'SHIPPED', 'RECEIVED', 'CLOSED'],
        amount_rules: { precision: 2, currency: 'CNY', ui_format: '¥{amount}' },
      },
    ],
  },
  {
    id: 'ticket-B',
    name: '工单系统 B',
    environments: ['test'],
    c_side: {
      type: 'h5',
      api_base: 'https://c-ticket.example.test',
      test_account: 'c_user_002',
    },
    b_side: {
      type: 'web_admin',
      url: 'https://admin-ticket.example.test',
      test_accounts: {
        admin: 'admin_002',
        agent: 'agent_001',
      },
    },
    business_objects: [
      {
        name: 'ticket',
        c_side: 'h5',
        b_side: 'web_admin',
        fields: ['ticket_id', 'user_id', 'status', 'priority'],
        state_machine: ['OPEN', 'PROCESSING', 'RESOLVED', 'CLOSED'],
      },
    ],
  },
]

export function getProject(id: string): ProjectConfig | undefined {
  return projects.find((p) => p.id === id)
}
