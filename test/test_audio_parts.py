import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from array import array

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src'))
from audio_parts import assemble,inspect

class Parts(unittest.TestCase):
    def test_timing(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp)
            def project(second,rows):
                p=folder/(str(second)+'.zip')
                tracks=[]
                imports=''
                with zipfile.ZipFile(p,'w') as z:
                    for uid,length,offset in rows:
                        name=str(uid)+'.flac'
                        f=folder/name
                        subprocess.run(['ffmpeg','-loglevel','error','-y','-f','s16le','-ar','48000','-ac','1','-i','pipe:0',str(f)],
                            input=array('h',[1000*uid]*length).tobytes(),check=True)
                        tracks.append(dict(filename=name,id=str(uid)*18,username='user'+str(uid)))
                        z.write(f,'pia_data/'+name)
                        imports+=f'<import filename="{name}" offset="{offset}"/>'
                    z.writestr('pia.aup','<project projname="pia_data">'+imports+'</project>')
                    z.writestr('pia-session.json',json.dumps(dict(tracks=tracks,startedAt=f'2026-12-02T00:00:0{second}Z')))
                return p
            a=project(0,[(1,48000,0),(3,24000,0)])
            b=project(2,[(2,24000,.25),(3,48000,0)])
            for clock,start in [(True,96000),(False,48000)]:
                dest=folder/(str(clock)+'.zip')
                assemble([a,b],dest,'test',clock)
                people=inspect(dest)['tracks']
                with zipfile.ZipFile(dest) as z:
                    def samples(uid):
                        data=z.read(people[str(uid)*18]['name'])
                        return array('h',subprocess.check_output(['ffmpeg','-loglevel','error','-i','pipe:0','-f','s16le','pipe:1'],input=data))
                    self.assertEqual(samples(2),array('h',[0]*(start+12000)+[2000]*24000+[0]*12000))
                    self.assertEqual(samples(1),array('h',[1000]*48000+[0]*start))
                    self.assertEqual(samples(3),array('h',[3000]*24000+[0]*(start-24000)+[3000]*48000))
            with self.assertRaisesRegex(ValueError,'sobrepõem'):
                assemble([b,a],folder/'bad.zip','test',True)
if __name__=='__main__':unittest.main()
