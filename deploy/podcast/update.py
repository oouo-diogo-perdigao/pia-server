import json,subprocess as sp,pathlib,hashlib
P=pathlib.Path
def k(*args,stdin=None):
 return sp.check_output(["k3s","kubectl","-n","pia-podcast-prod",*args],input=stdin,text=True)
cm=json.loads(k("get","cm/worker-code","-o","json"))
before=cm["data"]
runner=before["diagnostic_runner.py"]
service=before["service.py"]
def swap(s,old,new):
 assert s.count(old)==1, old
 return s.replace(old,new)
if "import report" not in runner:
 runner=swap(runner,"from podcast_automation import server_worker","from podcast_automation import server_worker\nimport report")
 runner=swap(runner,'event["diagnostic"]=detail','event["diagnostic"]=report.explain(exc,event,detail)')
 runner=swap(runner,'    original = AudioManager.ffmpeg','    report.install()\n    original = AudioManager.ffmpeg')
 service=swap(service,'send({"event":"error","diagnostic":event.get("diagnostic")})','send({"event":"error","diagnostic":dict(event.get("diagnostic") or {}, stageIndex=phase)})')
 service=swap(service,'        result = None\n        for line in child.stdout:', '        result = None\n        reported = False\n        for line in child.stdout:')
 service=swap(service,'                record("error",code=', '                reported = True\n                record("error",code=')
 service=swap(service,'if rc < 0:', 'if not reported and (rc or not result):')
 service=swap(service,'            except (ValueError, KeyError, OSError, TypeError):\n                return self.send_error(400)', '''            except (ValueError, KeyError, OSError, TypeError) as exc:
                why = {"wrong artifact":"mismatch","different title":"title","disk":"disk","invalid action":"invalid"}.get(str(exc),"invalid")
                data = {"exception":type(exc).__name__, "errno":getattr(exc,"errno",None),"issue":why}
                self.send_response(400)
                self.end_headers()
                self.wfile.write(json.dumps({"event":"error","diagnostic":data}).encode()+b"\\n")
                return''')
 service=swap(service,'                print("job failed", type(exc).__name__)', '''                print("job failed", type(exc).__name__)
                if str(exc)!="worker failed":
                    import report
                    send({"event":"error","diagnostic":report.diagnostic(exc,{})})''')
changes={f:P(f).read_text() for f in ("report.py","reader.js","reader.css","resumable.py")}
if "resumable.py" not in runner:
 runner=swap(runner,"from podcast_automation import server_worker", """import importlib.util
spec = importlib.util.spec_from_file_location("podcast_automation.resumable",Path(__file__).with_name("resumable.py"))
server_worker = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = server_worker
spec.loader.exec_module(server_worker)""")
changes.update({"diagnostic_runner.py":runner,"service.py":service})
for key,val in changes.items():
 if key.endswith(".py"):compile(val,key,"exec")
P("backup.json").write_text(json.dumps(before))
P("next.json").write_text(json.dumps(changes))
if __name__=="__main__":
 print(k("patch","cm/worker-code","--type=merge","--patch-file","/dev/stdin",stdin=json.dumps({"metadata":{"resourceVersion":cm['metadata']['resourceVersion']},"data":changes})))
 print(k("rollout","restart","deployment/worker"))
 print(k("rollout","status","deployment/worker","--timeout=120s"))
