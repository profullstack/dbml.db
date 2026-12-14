/**
 * "Works with": other DBML tools worth knowing, linked from /docs and
 * /llms.txt. Picked from the DBML ecosystem list (dbml.dbdiagram.io/ecosystem);
 * every link answered 200 when it was added (2026-12-14).
 */
export const WORKS_WITH = [
  {
    group: 'Write DBML in your editor',
    blurb: 'Then validate, review and convert it here.',
    items: [
      { name: 'DBML for VS Code', url: 'https://marketplace.visualstudio.com/items?itemName=duynvu.dbml-language', what: 'syntax highlighting and language support' },
      { name: 'DBML for JetBrains IDEs', url: 'https://plugins.jetbrains.com/plugin/30905-dbml', what: 'IntelliJ, PyCharm, DataGrip' },
      { name: 'vim-dbml', url: 'https://github.com/jidn/vim-dbml', what: 'Vim syntax and filetype' },
      { name: 'dbd-mode', url: 'https://github.com/ccod/dbd-mode', what: 'Emacs major mode' },
      { name: 'tree-sitter-dbml', url: 'https://github.com/dynamotn/tree-sitter-dbml', what: 'tree-sitter grammar (Neovim, Helix, Zed)' },
    ],
  },
  {
    group: 'Get DBML from what you already have',
    blurb: 'dbml.db imports SQL DDL, Rails schema.rb and Prisma itself; these cover other stacks.',
    items: [
      { name: 'DbmlForDjango', url: 'https://github.com/hamedsj/DbmlForDjango', what: 'Django models to and from DBML' },
      { name: 'Kacher', url: 'https://github.com/aphisitworachorch/kacher', what: 'Laravel (Doctrine) schemas to DBML' },
      { name: 'prisma-dbml-generator', url: 'https://github.com/notiz-dev/prisma-dbml-generator', what: 'DBML on every prisma generate' },
      { name: 'FloorPlan', url: 'https://github.com/julioz/FloorPlan', what: 'Android Room schemas to DBML' },
      { name: 'snowflake-dbml-generator', url: 'https://github.com/ryanrozich/snowflake-dbml-generator', what: 'Snowflake to DBML, with relationship inference' },
    ],
  },
  {
    group: 'Parse DBML in your language',
    blurb: 'For agents and tools that do not run JavaScript.',
    items: [
      { name: 'PyDBML', url: 'https://github.com/Vanderhoof/PyDBML', what: 'Python' },
      { name: 'dbml-go', url: 'https://github.com/duythinht/dbml-go', what: 'Go' },
      { name: 'dbml-java', url: 'https://github.com/nilswende/dbml-java', what: 'Java 17+' },
      { name: 'dbml-parser', url: 'https://github.com/butschster/dbml-parser', what: 'PHP 8' },
      { name: 'Ivy.Dbml.Parser', url: 'https://github.com/Ivy-Interactive/Ivy.Dbml.Parser', what: '.NET' },
      { name: 'Elixir DBML', url: 'https://github.com/saleyn/dbml', what: 'Elixir, plus Ecto schema generators' },
    ],
  },
  {
    group: 'Docs and diagrams',
    blurb: 'Our own export --to markdown is in the same spirit as dbmlgraph.',
    items: [
      { name: 'dbmlgraph', url: 'https://github.com/verryp/dbmlgraph', what: 'LLM-ready Markdown docs and a knowledge graph from DBML' },
      { name: 'dbml-renderer', url: 'https://github.com/softwaretechnik-berlin/dbml-renderer', what: 'DBML to SVG on the command line' },
    ],
  },
  {
    group: 'The language',
    blurb: '',
    items: [
      { name: 'DBML docs', url: 'https://dbml.dbdiagram.io/docs', what: 'the language reference, by Holistics' },
      { name: 'DBML ecosystem', url: 'https://dbml.dbdiagram.io/ecosystem/', what: 'every DBML tool, official and community' },
    ],
  },
];

/** Markdown list for /llms.txt. */
export const worksWithText = () => WORKS_WITH.map((g) => `### ${g.group}\n${g.items.map((i) => `- ${i.name}: ${i.url} (${i.what})`).join('\n')}`).join('\n\n');
