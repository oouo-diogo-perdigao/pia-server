"""Read Craig/PIA projects and assemble synchronized mono FLAC tracks at 48 kHz."""
import json
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from xml.etree import ElementTree as ET

RATE = 48000
LIMIT = RATE * 3600 * 24

def check(ok, reason):
    if not ok:
        raise ValueError(reason)

def inspect(path):
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        check(len(names) <= 300 and len(names) == len(set(names)) and
              sum(i.file_size for i in z.infolist()) <= 16*1024**3, 'ZIP grande demais ou com entradas duplicadas.')
        def small(key):
            check(z.getinfo(key).file_size < 1024**2, 'Metadados grandes demais.')
            return z.read(key).decode('utf-8-sig')
        if 'pia-session.json' in names:
            meta = json.loads(small('pia-session.json'))
            people = {t['filename']:(t['id'],t['username']) for t in meta['tracks']}
            project = 'pia.aup'
            result = dict(source='PIA', startedAt=meta['startedAt'])
        else:
            check('info.txt' in names,'Sem info.txt do Craig.')
            info = small('info.txt')
            def field(label):
                m = re.search('^'+label+r':[ \t]*(.+)',info,re.M)
                check(m,'Metadados do Craig incompletos.')
                return m[1].strip()
            def identifier(label):
                return re.search(r'\((\d{17,20})\)$',field(label))[1]
            users = re.findall(r'^\s*([^\r\n]+?)#\d+ \((\d{17,20})\)\s*$',info.split('Tracks:')[-1],re.M)
            people = {}
            for name in names:
                match = re.fullmatch(r'[^/]+_data/(\d+)-([^/]+)\.flac',name,re.I)
                if match:
                    number = int(match[1])
                    check(1 <= number <= len(users),'Número de faixa inválido.')
                    username, uid = users[number-1]
                    check(username.strip().lower()==match[2].lower(),'Nome divergente entre a faixa e o info.txt.')
                    people[name.split('/')[-1]] = (uid,username.strip())
            project, = [n for n in names if re.fullmatch(r'[\w-]+\.aup',n)]
            start = datetime.fromisoformat(field('Start time'))
            check(start.tzinfo,'Data sem fuso no Craig.')
            result = dict(source='Craig',guildId=identifier('Guild'),channelId=identifier('Channel'),
                          startedAt=start.astimezone(timezone.utc).isoformat())
        xml = small(project)
        check('<!ENTITY' not in xml,'Projeto inválido.')
        doc = ET.fromstring(xml)
        tracks = {}
        for entry in doc.findall('{*}import'):
            filename = entry.attrib['filename']
            uid, user = people[filename]
            check(re.fullmatch(r'\d{17,20}',uid) and uid not in tracks and '/' not in filename and '\\' not in filename,
                  'Faixa inválida ou participante repetido.')
            name = doc.attrib['projname']+'/'+filename
            with z.open(name) as f:
                header = f.read(26)
            v = int.from_bytes(header[18:26],'big')
            samples = v & ((1<<36)-1)
            offset = round(float(entry.get('offset','0'))*RATE)
            check(header[:4]==b'fLaC' and v>>44==RATE and 0<samples<=LIMIT and 0<=offset<LIMIT,
                  'FLAC inválido ou fora do padrão de 48 kHz.')
            tracks[uid]=dict(username=user,name=name,samples=samples,offset=offset)
        check(0<len(tracks)<=40 and len(tracks)==len(people),'Faixas ausentes no projeto.')
        duration = max(t['offset']+t['samples'] for t in tracks.values())
        check(duration<=LIMIT,'Gravação maior que 24 horas.')
        return dict(result,tracks=tracks,samples=duration)

def silence(stream, samples):
    block = bytes(2*RATE)
    while samples>0:
        stream.write(block[:samples*2])
        samples -= RATE

def assemble(paths, output, recording_id, gaps):
    parts = [inspect(p) for p in paths]
    gap = [0]
    for a,b in zip(parts,parts[1:]):
        delta = round((datetime.fromisoformat(b['startedAt'])-datetime.fromisoformat(a['startedAt'])).total_seconds()*RATE)-a['samples']
        if gaps:
            check(delta>=-RATE,'As partes se sobrepõem. Revise a ordem ou use somente o áudio completo.')
        gap.append(max(0,delta) if gaps else 0)
    total = sum(gap)+sum(p['samples'] for p in parts)
    check(total<=LIMIT,'A junção ultrapassa 24 horas.')
    users = {uid:t['username'] for p in parts for uid,t in p['tracks'].items()}
    check(len(users)<=40,'Há mais de 40 participantes.')
    project=ET.Element('project',xmlns='http://audacity.sourceforge.net/xml/',projname='pia_data',version='1.3.0',audacityversion='2.4.2',rate='48000')
    entries=[]
    with tempfile.TemporaryDirectory(dir=Path(output).parent) as tmp, zipfile.ZipFile(output,'x') as out:
        for i,(uid,user) in enumerate(users.items(),1):
            dest=Path(tmp)/'track.flac'
            name=str(i)+'-'+re.sub(r'[^\w.-]','_',user)[:80]+'.flac'
            entries.append(dict(id=uid,username=user,filename=name))
            ET.SubElement(project,'import',filename=name,name=user,offset='0')
            with subprocess.Popen(['ffmpeg','-nostdin','-v','error','-f','s16le','-ar','48000','-ac','1','-i','pipe:0','-threads','1','-compression_level','3',str(dest)],stdin=subprocess.PIPE) as enc:
                for path,part,pause in zip(paths,parts,gap):
                    silence(enc.stdin,pause)
                    track=part['tracks'].get(uid)
                    if not track:
                        silence(enc.stdin,part['samples'])
                        continue
                    silence(enc.stdin,track['offset'])
                    src=Path(tmp)/'input.flac'
                    with zipfile.ZipFile(path) as z,z.open(track['name']) as f,src.open('wb') as target:
                        shutil.copyfileobj(f,target)
                    with subprocess.Popen(['ffmpeg','-nostdin','-v','error','-xerror','-threads','1','-f','flac','-i',str(src),'-f','s16le','-ar','48000','-ac','1','pipe:1'],stdout=subprocess.PIPE) as dec:
                        size=0
                        while data:=dec.stdout.read(131072):
                            enc.stdin.write(data)
                            size+=len(data)
                        check(dec.wait()==0 and size==2*track['samples'],'A duração da faixa diverge do áudio decodificado.')
                    silence(enc.stdin,part['samples']-track['offset']-track['samples'])
                enc.stdin.close()
                check(enc.wait()==0,'Não foi possível gerar a faixa.')
            out.write(dest,'pia_data/'+name)
            dest.unlink()
        out.writestr('pia.aup',ET.tostring(project,encoding='utf-8',xml_declaration=True))
        meta=dict(version=1,source='pia-server-discord',id=recording_id,startedAt=parts[0]['startedAt'],
                  durationMs=round(total/48),participants=list(users),tracks=entries)
        out.writestr('pia-session.json',json.dumps(meta))
    return dict(durationMs=meta['durationMs'],usernames=users)

if __name__=='__main__':
    try:
        args=sys.argv[1:]
        print(json.dumps(inspect(args[0]) if len(args)==1 else assemble(args[3:],args[0],args[1],args[2]=='clock')))
    except Exception as exc:
        print(json.dumps(dict(error=str(exc) if type(exc)==ValueError and str(exc).endswith('.') else 'Falha ao ler o projeto ou suas faixas: '+type(exc).__name__)))
