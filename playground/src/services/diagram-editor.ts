import {
  BlockExpressionNode, Compiler, DBMLDiagnosticsProvider, ElementDeclarationNode, Filepath,
  FunctionApplicationNode, InfixExpressionNode, ListExpressionNode, MemoryProjectLayout, SymbolKind, UNHANDLED,
  addDoubleQuoteIfNeeded, applyTextEdits, splitQualifiedIdentifier,
  type Database, type EndpointRef, type TextEdit,
} from '@dbml/parse';

export type DiagramTable = Database['tables'][number];
export type DiagramColumn = DiagramTable['fields'][number];
export type DiagramRef = Database['refs'][number];
type TokenRange = DiagramColumn['token'];
type Range = Pick<TextEdit, 'start' | 'end'>;

export interface ColumnInput {
  name: string;
  type: string;
  pk: boolean;
  notNull: boolean;
  unique: boolean;
  increment: boolean;
  defaultValue: string;
}

export type Relation = '>' | '<' | '-' | '<>';
export type Endpoint = EndpointRef & { fieldNames: string[] };

export function tableId (schemaName: string | null | undefined, name: string) {
  return JSON.stringify([schemaName || 'public', name]);
}

export function tableLabel (table: Pick<DiagramTable, 'schemaName' | 'name'>) {
  return table.schemaName && table.schemaName !== 'public' ? `${table.schemaName}.${table.name}` : table.name;
}

export function relationOf (ref: DiagramRef): Relation {
  const [left, right] = ref.endpoints;
  if (left.relation === right.relation) return left.relation === '1' ? '-' : '<>';
  return left.relation === '*' ? '>' : '<';
}

export function columnType (column: DiagramColumn) {
  const { type } = column;
  return `${type.schemaName ? `${type.schemaName}.` : ''}${type.type_name}`;
}

const range = (token: TokenRange): Range => ({ start: token.start.offset, end: token.end.offset });
const replace = (where: Range, newText = ''): TextEdit => ({ start: where.start, end: where.end, newText });
const at = (offset: number, newText: string) => replace({ start: offset, end: offset }, newText);
const id = addDoubleQuoteIfNeeded;

function identifier (value: string, label: string) {
  const name = value.trim();
  if (!name || /[\r\n\x00]/.test(name)) throw new Error(`Enter a valid ${label}.`);
  return name;
}

function qualifiedName (schema: string | null | undefined, table: string) {
  return schema ? `${id(schema)}.${id(table)}` : id(table);
}

function endpointText (endpoint: Endpoint) {
  const fields = endpoint.fieldNames.map(id);
  const field = fields.length === 1 ? fields[0] : `(${fields.join(', ')})`;
  return `${qualifiedName(endpoint.schemaName, endpoint.tableName)}.${field}`;
}

function relationText (left: Endpoint, op: Relation, right: Endpoint) {
  return `${endpointText(left)} ${op} ${endpointText(right)}`;
}

function createContext (files: Record<string, string>) {
  const layout = new MemoryProjectLayout();
  for (const [path, source] of Object.entries(files)) layout.setSource(Filepath.from(path), source);
  const compiler = new Compiler(layout);
  const diagnostics = new DBMLDiagnosticsProvider(compiler);
  return { compiler, diagnostics };
}

const flagNames = new Set(['pk', 'primary key', 'null', 'not null', 'unique', 'increment']);
function flagSettings (column: ColumnInput) {
  return [
    column.pk && 'pk', column.notNull && 'not null', column.unique && 'unique', column.increment && 'increment',
  ].filter((flag): flag is string => !!flag);
}

/** The canvas applies targeted edits to the current source and validates the result before writing. */
export function openDiagram (files: Record<string, string>, path: string) {
  const source = files[path] ?? '';
  const file = Filepath.from(path);
  const { compiler, diagnostics } = createContext(files);
  const errors = diagnostics.provideErrors(file);
  const db = compiler.interpretFile(file).getValue();
  const problem = db?.diagramType === 'arch'
    ? 'This editor handles database diagrams.'
    : errors.length ? String(errors[0].text) : db ? '' : 'Fix the DBML errors to edit the diagram.';
  const decls = compiler.parseFile(file).getValue()?.ast.declarations ?? [];
  const isLocal = (token: TokenRange) => token.filepath.equals(file);
  const nl = source.includes('\r\n') ? '\r\n' : '\n';

  function slice (where: Range) {
    return source.slice(where.start, where.end);
  }

  function declaration (token: TokenRange) {
    const node = decls.find((item) => item.start === token.start.offset);
    if (!isLocal(token) || !node) throw new Error('Open the DBML file where this item is defined to edit it.');
    return node;
  }

  function tableBlock (table: DiagramTable) {
    const block = declaration(table.token).body;
    if (!(block instanceof BlockExpressionNode) || !block.blockCloseBrace) throw new Error('Could not locate the table body.');
    return block;
  }

  function columnNode (table: DiagramTable, token: TokenRange) {
    const node = tableBlock(table).body.find((item) => item.start === token.start.offset);
    if (!isLocal(token) || !(node instanceof FunctionApplicationNode) || !node.callee) {
      throw new Error('Edit this column in its original DBML declaration.');
    }
    return node;
  }

  function columnSettings (node: FunctionApplicationNode) {
    return node.args.find((arg): arg is ListExpressionNode => arg instanceof ListExpressionNode);
  }

  function settingName (setting: ListExpressionNode['elementList'][number]) {
    return setting.name ? slice(setting.name).trim().toLowerCase().replace(/\s+/g, ' ') : '';
  }

  function append (text: string) {
    const gap = !source.trim() || source.endsWith(nl + nl) ? '' : source.endsWith(nl) ? nl : nl + nl;
    return at(source.length, `${gap}${text}${nl}`);
  }

  function eraseLine (where: Range) {
    const start = source.lastIndexOf('\n', where.start - 1) + 1;
    const newline = source.indexOf('\n', where.end);
    const end = newline === -1 ? source.length : newline + 1;
    if (source.slice(start, where.start).trim() || source.slice(where.end, end).trim()) return replace(where);
    return replace({ start, end });
  }

  function refMetadata (ref: DiagramRef) {
    if (!ref.name) return [];
    return decls.filter((node) => {
      if (node.type?.value.toLowerCase() !== 'metadata' || node.targetKind?.value.toLowerCase() !== 'ref' || !node.name) return false;
      const parts = splitQualifiedIdentifier(slice(node.name));
      return tableId(parts.length > 1 ? parts[0] : null, parts.at(-1) ?? '') === tableId(ref.schemaName, ref.name!);
    }).map(eraseLine);
  }

  function addInside (block: BlockExpressionNode, text: string) {
    const close = block.blockCloseBrace!.start;
    const lineStart = source.lastIndexOf('\n', close - 1) + 1;
    const preceding = source.slice(lineStart, close);
    const child = block.body[0];
    const childIndent = child && source.slice(source.lastIndexOf('\n', child.start - 1) + 1, child.start);
    const onSeparateLine = /^[\t ]*$/.test(preceding);
    const indent = typeof childIndent === 'string' && /^[\t ]+$/.test(childIndent) ? childIndent : `${onSeparateLine ? preceding : ''}  `;
    return onSeparateLine
      ? at(lineStart, `${indent}${text}${nl}`)
      : at(close, `${nl}${indent}${text}${nl}`);
  }

  function commit (edits: TextEdit[]) {
    if (problem) throw new Error(problem);
    // Larger removals can contain inline Refs or metadata edits that vanish with their owner.
    const ordered = edits.toSorted((a, b) => a.start - b.start || b.end - a.end);
    const unique: TextEdit[] = [];
    for (const edit of ordered) {
      const last = unique.at(-1);
      if (last && edit.start < last.end) {
        if (edit.start === last.start && edit.end === last.end && edit.newText === last.newText) continue;
        if (last.newText === '' && edit.end <= last.end) continue;
        throw new Error('These changes overlap. Edit the affected declarations in DBML.');
      }
      unique.push(edit);
    }
    return validate(applyTextEdits(source, unique));
  }

  function validate (next: string) {
    if (source === next) return next;
    const candidate = createContext({ ...files, [path]: next });
    for (const p of Object.keys(files)) {
      const fp = Filepath.from(p);
      const after = candidate.diagnostics.provideErrors(fp);
      if (p === path && after.length) throw new Error(String(after[0].text));
      if (p === path || !after.length) continue;
      const previous = diagnostics.provideErrors(fp).map((error) => String(error.text));
      for (const error of after) {
        const message = String(error.text);
        const index = previous.indexOf(message);
        if (index === -1) throw new Error(`${p}: ${message}`);
        previous.splice(index, 1);
      }
    }
    return next;
  }

  function removeRefEdits (ref: DiagramRef) {
    const where = range(ref.token);
    if (!isLocal(ref.token)) throw new Error('Open the DBML file where this relationship is defined to edit it.');
    const standalone = decls.find((node) => node.start === where.start && node.type?.value.toLowerCase() === 'ref');
    if (standalone) return [eraseLine(standalone), ...refMetadata(ref)];
    for (const table of db?.tables ?? []) {
      const owner = table.fields.find((field) => isLocal(field.token)
        && field.inline_refs.some((inline) => isLocal(inline.token) && inline.token.start.offset === where.start));
      if (!owner) continue;
      const list = columnSettings(columnNode(table, owner.token));
      const index = list?.elementList.findIndex((item) => item.start === where.start) ?? -1;
      if (!list || index < 0) break;
      if (list.elementList.length === 1) return [replace(list)];
      // Remove the attribute and one comma, preserving trivia and the other settings.
      const comma = list.commaList[index] ?? list.commaList[index - 1];
      return [replace(where), ...(comma ? [replace(comma)] : [])];
    }
    throw new Error('Could not locate this relationship in the DBML.');
  }

  function relatedRefs (table: DiagramTable, column?: DiagramColumn) {
    return (db?.refs ?? []).filter((ref) => ref.endpoints.some((end) =>
      tableId(end.schemaName, end.tableName) === tableId(table.schemaName, table.name)
      && (!column || end.fieldNames.includes(column.name))));
  }

  function metadataEdits (references: ReturnType<Compiler['symbolReferences']>) {
    return references.flatMap((reference) => {
      const parent = reference.parent;
      return reference.filepath.equals(file) && parent instanceof ElementDeclarationNode && parent.type?.value.toLowerCase() === 'metadata'
        ? [eraseLine(parent)] : [];
    });
  }

  function tableColumns (table: ElementDeclarationNode) {
    const symbol = compiler.nodeSymbol(table).getFiltered(UNHANDLED);
    return (symbol && compiler.symbolMembers(symbol).getFiltered(UNHANDLED) || [])
      .filter((member) => member.kind === SymbolKind.Column);
  }

  function renameTable (table: DiagramTable, input: string) {
    const node = declaration(table.token);
    const name = identifier(input, 'table name');
    if (name === table.name) return source;
    const schema = table.schemaName ?? undefined;
    const oldTable = { schema, table: table.name };
    const newTable = { schema, table: name };
    const changes = compiler.renameTable(file, oldTable, newTable);
    if (!changes.has(path)) throw new Error('Could not rename this table.');
    for (const [changedPath, changedSource] of changes) {
      if (changedPath !== path && changedSource !== files[changedPath]) throw new Error(`This rename also affects ${changedPath}. Update both files in the DBML editor.`);
    }
    const edits = compiler.renameTableEdit(file, oldTable, newTable);
    // The compiler binds Metadata Column's table and column tokens to the column symbol.
    for (const column of tableColumns(node)) {
      for (const reference of compiler.symbolReferences(column)) {
        const parent = reference.parent;
        if (!(parent instanceof ElementDeclarationNode) || parent.targetKind?.value.toLowerCase() !== 'column'
          || !(parent.name instanceof InfixExpressionNode) || reference.end !== parent.name.leftExpression?.end) continue;
        if (!reference.filepath.equals(file)) throw new Error(`This rename also affects ${reference.filepath.absolute}. Update both files in the DBML editor.`);
        if (splitQualifiedIdentifier(slice(reference)).at(-1) === table.name) edits.push(replace(reference, id(name)));
      }
    }
    return commit(edits);
  }

  function removeTable (table: DiagramTable) {
    const node = declaration(table.token);
    const symbol = compiler.nodeSymbol(node).getFiltered(UNHANDLED);
    const edits = [eraseLine(node), ...relatedRefs(table).filter((ref) => {
      const refRange = range(ref.token);
      return !isLocal(ref.token) || refRange.start < node.start || refRange.end > node.end;
    }).flatMap(removeRefEdits)];
    const references = symbol ? compiler.symbolReferences(symbol) : [];
    edits.push(...metadataEdits(references));
    for (const member of tableColumns(node)) edits.push(...metadataEdits(compiler.symbolReferences(member)));
    for (const reference of references) {
      if (!reference.filepath.equals(file)) continue;
      const parent = reference.parent;
      if (parent instanceof ElementDeclarationNode && parent.type?.value.toLowerCase() === 'tablegroup') {
        const block = parent.body;
        if (!(block instanceof BlockExpressionNode)) continue;
        const entry = block.body.find((item) => item.containsEq(reference));
        if (entry) edits.push(eraseLine(entry));
      }
    }
    return commit(edits);
  }

  function saveColumn (table: DiagramTable, column: DiagramColumn | null, input: ColumnInput) {
    const name = identifier(input.name, 'column name');
    const type = input.type.trim();
    if (!type || /[\r\n]/.test(type)) throw new Error('Enter a DBML column type.');
    const flags = flagSettings(input);
    const defaultValue = input.defaultValue.trim();
    if (!column) {
      const settings = [...flags, ...(defaultValue ? [`default: ${defaultValue}`] : [])];
      return commit([addInside(tableBlock(table), `${id(name)} ${type}${settings.length ? ` [${settings.join(', ')}]` : ''}`)]);
    }
    const node = columnNode(table, column.token);
    const edits: TextEdit[] = [];
    const oldType = node.args[0];
    if (!oldType) throw new Error('Could not locate the column type.');
    if (type !== slice(oldType)) edits.push(replace(oldType, type));

    if (name !== column.name) {
      const symbol = tableColumns(declaration(table.token)).find((member) => member.name === column.name);
      const references = symbol ? compiler.symbolReferences(symbol).filter((reference) => {
        const parent = reference.parent;
        return !(parent instanceof ElementDeclarationNode) || parent.targetKind?.value.toLowerCase() !== 'column'
          || reference.end === parent.name?.end;
      }) : [];
      if (references.some((ref) => !ref.filepath.equals(file))) throw new Error('This rename affects other files. Update their references in the DBML editor.');
      edits.push(...[node.callee!, ...references].map((ref) => replace(ref, id(name))));
    }

    const list = columnSettings(node);
    const currentDefault = list?.elementList.find((entry) => settingName(entry) === 'default');
    const existingDefault = currentDefault?.value ? slice(currentDefault.value) : '';
    const flagsChanged = input.pk !== !!column.pk || input.unique !== !!column.unique
      || input.increment !== !!column.increment || input.notNull !== !!column.not_null;
    if (flagsChanged || defaultValue !== existingDefault) {
      const preserved = list?.elementList.filter((entry) => {
        const setting = settingName(entry);
        return !(flagsChanged && flagNames.has(setting)) && !(defaultValue !== existingDefault && setting === 'default');
      }).map(slice) ?? [];
      if (flagsChanged) preserved.push(...flags);
      if (defaultValue !== existingDefault && defaultValue) preserved.push(`default: ${defaultValue}`);
      const settings = preserved.length ? `[${preserved.join(', ')}]` : '';
      if (list) edits.push(replace(list, settings));
      else if (settings) edits.push(at(node.end, ` ${settings}`));
    }
    return commit(edits);
  }

  function removeColumn (table: DiagramTable, column: DiagramColumn) {
    const node = columnNode(table, column.token);
    const refs = relatedRefs(table, column).filter((ref) => !isLocal(ref.token) || !node.containsEq(ref.token.start.offset));
    const indexes = table.indexes.filter((index) => index.columns.some((entry) => entry.type === 'column' && entry.value === column.name));
    const symbol = compiler.nodeSymbol(node).getFiltered(UNHANDLED);
    const metadata = metadataEdits(symbol ? compiler.symbolReferences(symbol) : []);
    return commit([eraseLine(node), ...metadata, ...refs.flatMap(removeRefEdits), ...indexes.map((index) => {
      if (!isLocal(index.token) || !tableBlock(table).containsEq(index.token.start.offset)) throw new Error('This column is used by an inherited index. Update it in DBML.');
      return eraseLine(range(index.token));
    })]);
  }

  function saveRef (ref: DiagramRef | null, left: Endpoint, op: Relation, right: Endpoint) {
    if (left.fieldNames.length !== right.fieldNames.length || !left.fieldNames.length) {
      throw new Error('Select the same number of columns on both sides.');
    }
    const text = relationText(left, op, right);
    if (!ref) return commit([append(`Ref: ${text}`)]);
    const where = range(ref.token);
    const node = isLocal(ref.token) && decls.find((item) => item.start === where.start && item.type?.value.toLowerCase() === 'ref');
    const body = node && node.body;
    const row = body instanceof BlockExpressionNode ? body.body[0] : body;
    if (row instanceof FunctionApplicationNode && row.callee) return commit([replace(row.callee, text)]);
    return commit([...removeRefEdits(ref), append(`Ref: ${text}`)]);
  }

  function defaultFor (table: DiagramTable, column: DiagramColumn) {
    const list = columnSettings(columnNode(table, column.token));
    const value = list?.elementList.find((entry) => settingName(entry) === 'default')?.value;
    return value ? slice(value) : '';
  }

  return {
    db, problem, source, isLocal, defaultFor, renameTable, removeTable, saveColumn, removeColumn, saveRef,
    typeFor: (table: DiagramTable, column: DiagramColumn) => slice(columnNode(table, column.token).args[0]),
    canEditColumn: (table: DiagramTable, column: DiagramColumn) => {
      try { columnNode(table, column.token); return true; } catch { return false; }
    },
    addTable: (name: string, schema: string) => commit([append(`Table ${qualifiedName(schema.trim(), identifier(name, 'table name'))} {${nl}  id int [pk]${nl}}`)]),
    removeRef: (ref: DiagramRef) => commit(removeRefEdits(ref)),
  };
}
