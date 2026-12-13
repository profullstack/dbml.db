"""Convert the WikiDBs 10k schema metadata to a compressed DBML catalog."""

import gzip
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path


ARCHIVE_MD5 = '71ebb739508f1a54b79c2112687d5d83'
SOURCE_URL = 'https://zenodo.org/records/8227452'
LICENSE_URL = 'https://creativecommons.org/licenses/by/4.0/'
OUTPUT = Path(__file__).resolve().parents[1] / 'src/schema-library/wikidbs.json.gz'
TYPES = {'quantity': 'decimal', 'time': 'timestamp', 'globe-coordinate': 'text'}


def identifiers(names, reserved=()):
    used = set(reserved)
    result = {}
    for name in names:
        base = re.sub(r'[\x00-\x1f\x7f"\\]', '_', name).strip() or '_'
        identifier = base
        suffix = 2
        while identifier in used:
            identifier = f'{base}_{suffix}'
            suffix += 1
        result[name] = identifier
        used.add(identifier)
    return result


def convert(metadata, member):
    topic_id, title = metadata['INFO']['start_table']
    tables = metadata['TABLES']
    table_names = identifiers(tables)
    dbml = [
        '// Adapted from WikiDBs 10k by Liane Vogel and Carsten Binnig (CC BY 4.0).',
        f'// Source: {SOURCE_URL} | License: {LICENSE_URL}',
        '// DBML adaptation adds Wikidata entity IDs as keys. Text holds entity IDs and other unmapped types.',
        '',
    ]
    refs = []
    for table, spec in tables.items():
        name = table_names[table]
        columns = identifiers(spec['COLUMNS'], reserved=('_wikidata_id',))
        dbml.extend([f'Table "{name}" {{', '  _wikidata_id text [pk]'])
        for column, datatype in zip(spec['COLUMNS'], spec['COLUMN_DATATYPES'], strict=True):
            dbml.append(f'  "{columns[column]}" {TYPES.get(datatype, "text")}')
        dbml.extend(['}', ''])

        for fk in spec['FOREIGN_KEYS']:
            column = columns[fk['FOREIGN_KEY'][1]]
            target = table_names[fk['REFERENCE_TABLE']]
            refs.append(f'Ref: "{name}"."{column}" > "{target}"._wikidata_id')

    refs = list(dict.fromkeys(refs))
    slug = hashlib.sha256(member.encode()).hexdigest()[:12]
    return {
        'id': f'wikidbs-{slug}',
        'name': title,
        'tags': [topic_id],
        'tableNames': list(table_names.values()),
        'relationshipCount': len(refs),
        'dbml': '\n'.join([*dbml, *refs, '']),
    }


def main(archive):
    with open(archive, 'rb') as source:
        if hashlib.file_digest(source, 'md5').hexdigest() != ARCHIVE_MD5:
            raise SystemExit(f'Expected the WikiDBs 10k archive from {SOURCE_URL}')

    records = []
    with zipfile.ZipFile(archive) as source:
        for member in sorted(source.namelist()):
            if member.endswith('/info_full.json'):
                records.append(convert(json.loads(source.read(member)), member))

    records.sort(key=lambda record: (record['name'].casefold(), record['id']))
    payload = json.dumps(records, ensure_ascii=False, separators=(',', ':')).encode()
    OUTPUT.write_bytes(gzip.compress(payload, mtime=0))
    print(f'Wrote {len(records):,} WikiDBs schemas to {OUTPUT}')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('Usage: python3 scripts/sync-wikidbs.py <wikidbs_10k.zip>')
    main(sys.argv[1])
