import type { SidebarsConfig } from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
  specSidebar: [
    'intro',
    'why',
    'concepts',
    {
      type: 'category',
      label: 'Resource Manifests',
      collapsed: false,
      items: [
        'resources/agent',
        'resources/tool',
        'resources/tool-runtimes',
        'resources/mount',
        'resources/bundle',
        'resources/schedule',
      ],
    },
    {
      type: 'category',
      label: 'Task Lifecycle',
      collapsed: false,
      items: [
        'capabilities/task-lifecycle',
        'capabilities/task-context',
        'capabilities/task-io',
        'capabilities/content',
        'capabilities/middleware',
        'capabilities/bindings',
        'capabilities/events',
        'capabilities/awaited-tasks',
        'capabilities/task-status',
      ],
    },
    'glossary',
    {
      type: 'category',
      label: 'Reference',
      collapsed: false,
      items: [
        'reference/cel',
        'reference/parameters',
      ],
    },
    'proposed',
  ],
};

export default sidebars;
