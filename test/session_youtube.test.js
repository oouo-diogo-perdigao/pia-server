import test from 'node:test';
import assert from 'node:assert/strict';
import {attachVideos} from '../src/session_youtube.js';

const row=()=>({code:'S01E02',title:'O dragão!',links:{MP3:'https://example.org/song.mp3'}});
const video={id:'abcdefghijk',title:'S1E2 - O Dragao'};
test('matches normalized title and episode, leaves music and unrelated sessions alone',()=>{
  const sessions=[row(),{...row(),code:'S02E02'},{...row(),title:'O início'}];
  attachVideos(sessions,[video,{id:'01234567890',title:'Tema do dragão'}]);
  assert.equal(sessions[0].links.YouTube,'https://www.youtube.com/watch?v=abcdefghijk');
  assert.ok(sessions.slice(1).every(r=>!r.links.YouTube));
});
test('does not guess for repeated episodes, ambiguous videos or bad IDs',()=>{
  for(const [rows,videos] of [
    [[row(),row()],[video]],[[row()],[video,{...video,id:'12345678901'}]],[[row()],[{...video,id:'../'}]]
  ]) assert.ok(attachVideos(rows,videos).every(r=>!r.links.YouTube));
});
