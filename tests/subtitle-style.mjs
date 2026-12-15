import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseAssDocument, exportAssDocument, customSubtitleStyle, exportToAss, exportToSrt, exportToVtt } from '../subtitle-engine.js';

const style = { previewFontFamily: 'Rubik', fontSize: 48, color: '#ffd631', outlineColor: '#145cff', outline: 8,
  shadow: 0, bold: true, italic: true, underline: true, align: 8, marginL: 0, marginR: 19, marginV: 45 };
const cue = { id: 'regular', start: 1, end: 3, text: 'כתובית לדוגמה' };
const generated = exportToAss([cue], style, { typography: 'custom' });
const line = (input, expression) => input.split(/\r?\n/).find((s) => expression.test(s))?.split(',');
assert.deepEqual(line(generated, /^Style:/).slice(1), ['Rubik', '103.2', '&H0031D6FF', '&H000000FF', '&H00FF5C14', '&H80000000', '1', '1', '1', '0', '100', '100', '0', '0', '1', '8', '0', '8', '0', '19', '45', '177']);
const boxed = exportToAss([cue], { ...style, bgBox: true }, { typography: 'custom' });
assert.equal(line(boxed, /^Style:/)[5], '&H66FF5C14');
assert.equal(line(boxed, /^Style:/)[15], '3');
assert.equal(customSubtitleStyle({ outline: 0, shadow: 0, marginV: 0 }).outline, 0);
assert.equal(customSubtitleStyle({ outline: null }).outline, 2.8);
for (const content of [exportToSrt([cue]), exportToVtt([cue])]) assert.doesNotMatch(content, /Rubik|31D6FF|font-size/);

const fixture = await readFile(new URL('./fixtures/hits.ass', import.meta.url), 'utf8');
const source = fixture + 'Dialogue: 0,0:00:01.00,0:00:03.00,Default,Dialogue,4,5,6,,{\\fnArial\\fs54\\bord2\\shad2\\c&H0000FF&\\rDefault}כתובית לדוגמה\n'
  + 'Dialogue: 0,0:00:01.00,0:00:03.00,Default,Song,0,0,0,karaoke,{\\k200}kimi no kokoro\n';
const doc = parseAssDocument(source), before = structuredClone(doc);
const ids = new Map(doc.cues.map((item, idx) => [item, idx+1]));
const custom = exportAssDocument(doc, doc.cues, style, { typography: 'custom' });
const preview = exportAssDocument(doc, doc.cues, style, { typography: 'custom', previewIds: ids });
assert.match(custom, /^Style: SubStudio_Custom,Rubik,38\.99,&H0031D6FF,[^\r\n]+,3\.02,0,8,0,10,17,1$/m);
assert.match(custom, /^Dialogue: [^\r\n]+,SubStudio_Custom,Dialogue,0,0,0,,כתובית לדוגמה$/m);
assert.match(preview, /^Dialogue: [^\r\n]+,SubStudio_Custom,\d+,0,0,0,,כתובית לדוגמה$/m);
for (const record of source.split('\n').filter((s) => /LEFT TITLE|MOVING LABEL|INVISIBLE TEXT|TRIMMED CAPTION|,Art,|,Song,/.test(s))) {
  assert.ok(custom.includes(record), record);
}
const plain = exportAssDocument(doc, doc.cues, style, { typography: 'source' });
assert.match(plain, /\{\\fnArial\\fs54\\bord2\\shad2\\c&H0000FF&\\rDefault\}/);
assert.doesNotMatch(plain, /SubStudio_Custom/);
assert.deepEqual(doc, before);

const ssa = `[Script Info]\nScriptType: v4.00\nPlayResX: 512\nPlayResY: 288\n\n[V4 Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, TertiaryColour, BackColour, Bold, Italic, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, AlphaLevel, Encoding\nStyle: Default,Arial,35,16777215,65535,0,0,0,0,1,2,0,2,10,10,10,0,1\n\n[Events]\nFormat: Marked, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: Marked=0,0:00:01.00,0:00:03.00,Default,Legacy,0,0,0,,Caption`;
const ssaDoc = parseAssDocument(ssa);
const legacy = exportAssDocument(ssaDoc, ssaDoc.cues, style, { typography: 'custom' });
assert.match(legacy, /^Style: SubStudio_Custom,Rubik,27\.52,3266303,3266303,16735252,16735252,-1,-1,1,2\.13,0,6,0,5,12,0,1$/m);
assert.match(legacy, /SubStudio_Custom,Legacy,0,0,0,,\{\\u1\}Caption/);
console.log('PASS custom ASS and SSA style, source and effect preservation, preview parity, clamping, compatibility exports');

// Lower opening/ending lyrics follow the custom style with their karaoke timing intact;
// upper subtitles are never restyled.
const opSource = `[Script Info]\nScriptType: v4.00+\nPlayResX: 960\nPlayResY: 408\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Liberation Sans,33,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,0,2,20,20,20,1\n\n[Events]\nFormat: Layer, Start, End, Style, Actor, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:03.00,Default,HebLyric,0,0,0,,{\\k50}אני יכולה להגיע\nDialogue: 0,0:00:01.00,0:00:03.00,Default,TopRomaji,0,0,0,,{\\an8\\k50}kimi no kokoro\n`;
const opCustom = exportAssDocument(parseAssDocument(opSource), parseAssDocument(opSource).cues, style, { typography: 'custom' });
assert.match(opCustom, /^Dialogue: [^\r\n]*SubStudio_Custom,HebLyric,0,0,0,,\{\\k50\}אני יכולה להגיע$/m);
assert.ok(opCustom.includes('Dialogue: 0,0:00:01.00,0:00:03.00,Default,TopRomaji,0,0,0,,{\\an8\\k50}kimi no kokoro'), 'upper karaoke line is byte-preserved');
console.log('PASS lower song lyrics take the custom style, upper karaoke stays untouched');
