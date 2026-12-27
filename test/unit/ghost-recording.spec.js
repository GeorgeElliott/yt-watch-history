'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('src/core/content.js', 'utf8');
const tracking = source.slice(source.indexOf('let rewatchingVideoId'), source.indexOf('const isWatchPage'));
const recording = source.slice(source.indexOf('const _doSaveProgressInternal'), source.indexOf('//  Adaptive Save Interval'));
const adTracking = source.slice(source.indexOf('// YouTube reuses'), source.indexOf('const getPlayerResponse'));
const lifecycle = source.slice(source.indexOf('const SHORT_VIDEO_SECONDS'), source.indexOf('//  History Cache'));

function harness(streamType = 'normal') {
  let now = 1000;
  const video = { currentTime: 0, duration: 100, paused: false };
  const messages = [];
  const callbacks = [];
  let adPlaying = false;
  const listeners = {};
  video.dataset = {};
  video.addEventListener = (name, callback) => { listeners[name] = callback; };
  const context = vm.createContext({
    Date: { now: () => now }, URLSearchParams, Math, Number,
    setInterval: () => 1, clearInterval: () => {},
    window: { location: { search: '?v=demo' } },
    document: { hidden: false, title: 'Demo', getElementById: () => null,
      querySelector: (selector) => selector === 'video' ? video : adPlaying ? {} : null },
    chrome: {
      storage: { local: { get: (_, callback) => callbacks.push(() => callback({ ghostModeActive: false, watchedThreshold: 95 })) } },
      runtime: { sendMessage: (message, callback) => { messages.push(message); if (callback) callbacks.push(() => callback({})); } }
    },
    isWatchPage: () => true, getVideoStreamState: () => streamType, isLiveStream: () => streamType === 'live',
    getChannelName: () => '', getChannelUrl: () => '', invalidateHistoryCache: () => {}
  });
  vm.runInContext(`${tracking}\n${adTracking}\n${recording}\n${lifecycle}`, context);
  return { context, video, messages, callbacks, listeners, setAd(value) { adPlaying = value; }, advance(seconds) { now += seconds * 1000; video.currentTime += seconds; }, run(code) { return vm.runInContext(code, context); } };
}

test('advert completion cannot record playback or start a rewatch', () => {
  const h = harness();
  h.run('ghostModeActive = false; attachVideoLifecycleListeners()');
  h.setAd(true);
  h.video.currentTime = h.video.duration;
  h.run('saveProgress(); saveProgressImmediate(); _doSaveProgressInternal()');
  h.listeners.ended();
  h.listeners.play();
  assert.equal(h.messages.length, 0);
  assert.equal(h.run('completedVideoId'), null);
  assert.equal(h.run('rewatchingVideoId'), null);
  h.setAd(false);
  h.listeners.ended();
  h.callbacks.shift()();
  assert.equal(h.messages.find(m => m.type === 'idb-record-playback').sample.progress, 1);
});

test('pending save is rejected if an advert starts or the page changes', () => {
  for (const change of ['ad', 'navigation', 'source']) {
    const h = harness();
    h.run('ghostModeActive = false; saveProgressImmediate()');
    if (change === 'ad') h.setAd(true);
    if (change === 'navigation') h.context.window.location.search = '?v=other';
    if (change === 'source') h.video.currentSrc = 'advert';
    h.callbacks.shift()();
    assert.equal(h.messages.length, 0, change);
  }
});

test('mid-roll adverts preserve buffered content time and restart the playback clock', () => {
  for (const type of ['normal', 'live', 'liveReplay']) {
    const h = harness(type);
    h.run('ghostModeActive = false; saveProgress()');
    h.advance(5);
    h.run('saveProgress()');
    h.setAd(true);
    h.advance(20);
    h.run('saveProgress()');
    h.setAd(false);
    h.video.currentTime = 5;
    h.run('saveProgress()');
    h.advance(3);
    h.run('flushActiveWatchTime(document.querySelector("video"), "demo", getVideoStreamState())');
    const sessions = h.messages.filter(m => m.type === 'idb-record-watch-session');
    assert.deepEqual(sessions.map(m => m.watchSession.seconds), [5, 3], type);
  }
});

test('ghost boundaries discard buffered time and restart tracking for normal, live, and replay', () => {
  for (const type of ['normal', 'live', 'liveReplay']) {
    const h = harness(type);
    h.run('ghostModeActive = false; saveProgress()');
    h.advance(10);
    h.run('saveProgress(); ghostModeActive = true; recordingGeneration++; resetRecordingTracking()');
    h.advance(20);
    h.run('saveProgress(); flushActiveWatchTime(document.querySelector("video"), "demo", getVideoStreamState())');
    assert.equal(h.messages.filter(m => m.type === 'idb-record-watch-session').length, 0);
    h.run('ghostModeActive = false; recordingGeneration++; resetRecordingTracking(); saveProgress()');
    h.advance(5);
    h.run('flushActiveWatchTime(document.querySelector("video"), "demo", getVideoStreamState())');
    const sessions = h.messages.filter(m => m.type === 'idb-record-watch-session');
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].watchSession.seconds, 5);
    assert.equal(sessions[0].watchSession.streamType, type);
  }
});



test('pending settings callbacks cannot save across a ghost transition', () => {
  const h = harness();
  h.run('ghostModeActive = false; saveProgressImmediate()');
  h.run('ghostModeActive = true; recordingGeneration++; resetRecordingTracking(); ghostModeActive = false; recordingGeneration++');
  h.callbacks.shift()();
  assert.equal(h.messages.filter(m => m.type === 'idb-record-playback').length, 0);
});

test('a ghost exit does not save until playback advances outside ghost mode', () => {
  const h = harness();
  h.video.currentTime = 50;
  h.run('ghostModeActive = false; ghostExitBaseline = { videoId: "demo", progress: 0.5, time: 50, token: "exit", observedPlayback: false }; saveProgressImmediate()');
  h.callbacks.shift()();
  assert.equal(h.messages.filter(m => m.type === 'idb-record-playback').length, 0);
  h.run('recordActiveWatchTime(document.querySelector("video"), "demo", "normal")');
  h.advance(5);
  h.run('recordActiveWatchTime(document.querySelector("video"), "demo", "normal"); saveProgressImmediate()');
  h.callbacks.shift()();
  const sample = h.messages.find(m => m.type === 'idb-record-playback').sample;
  assert.equal(sample.currentTime, 55);
  assert.equal(sample.ghostExit.time, 50);
});

test('completion reached during ghost mode remains suppressed after playback resumes', () => {
  const h = harness();
  h.video.currentTime = 99;
  h.run('ghostModeActive = false; ghostExitBaseline = { videoId: "demo", progress: 0.99, time: 98, token: "exit", observedPlayback: true }; saveProgressImmediate()');
  h.callbacks.shift()();
  assert.equal(h.messages.find(m => m.type === 'idb-record-playback').sample.suppressCompletion, true);
});

test('playback sends a completion sample and claims a rewatch only once', () => {
  const h = harness();
  h.video.currentTime = 96;
  h.run('ghostModeActive = false; rewatchingVideoId = "demo"; _doSaveProgressInternal(95); _doSaveProgressInternal(95)');
  const samples = h.messages.filter(m => m.type === 'idb-record-playback').map(m => m.sample);
  assert.equal(samples.length, 2);
  assert.equal(samples[0].progress, 0.96);
  assert.equal(samples[0].rewatch, true);
  assert.equal(samples[1].rewatch, false);
});

test('threshold, ended, and repeated saves claim a rewatch once', () => {
  const h = harness();
  h.run('ghostModeActive = false; rewatchingVideoId = "demo"; attachVideoLifecycleListeners()');
  h.video.currentTime = 96;
  h.run('_doSaveProgressInternal(95)');
  h.video.currentTime = 100;
  h.listeners.ended();
  h.callbacks.splice(0).forEach(callback => callback());
  h.run('_doSaveProgressInternal(95)');
  const samples = h.messages.filter(m => m.type === 'idb-record-playback').map(m => m.sample);
  assert.equal(samples.filter(sample => sample.rewatch).length, 1);
  assert.equal(h.run('completedVideoId'), 'demo');
});

test('replaying the final seconds does not arm another completion', () => {
  const h = harness();
  h.run('ghostModeActive = false; attachVideoLifecycleListeners()');
  h.video.currentTime = 100;
  h.run('_doSaveProgressInternal(95)');
  h.video.currentTime = 98;
  h.listeners.seeked();
  h.listeners.play();
  h.run('_doSaveProgressInternal(95)');
  assert.equal(h.run('rewatchingVideoId'), null);
  assert.equal(h.messages.filter(m => m.type === 'idb-record-playback').some(m => m.sample.rewatch), false);
});

test('a low completion threshold does not mistake forward playback for a restart', () => {
  const h = harness();
  h.run('ghostModeActive = false; attachVideoLifecycleListeners()');
  h.video.currentTime = 1;
  h.run('_doSaveProgressInternal(1)');
  h.video.currentTime = 2;
  h.listeners.timeupdate();
  assert.equal(h.run('rewatchingVideoId'), null);
});

test('restarts and automatic loops arm exactly one new rewatch', () => {
  for (const event of ['play', 'timeupdate', 'seeked']) {
    const h = harness();
    h.run('ghostModeActive = false; attachVideoLifecycleListeners()');
    h.video.currentTime = 100;
    h.run('_doSaveProgressInternal(95)');
    for (let loop = 0; loop < 2; loop++) {
      h.video.currentTime = 0;
      h.listeners[event]();
      assert.equal(h.run('rewatchingVideoId'), 'demo', event);
      h.video.currentTime = 96;
      h.run('_doSaveProgressInternal(95); _doSaveProgressInternal(95)');
    }
    const samples = h.messages.filter(m => m.type === 'idb-record-playback').map(m => m.sample);
    assert.equal(samples.filter(sample => sample.rewatch).length, 2, event);
  }
});

test('live playback after Ghost Mode starts from the exit time', () => {
  const h = harness('live');
  h.run('ghostModeActive = false; ghostExitBaseline = { videoId: "demo", progress: 0, time: 50, token: "exit", observedPlayback: false }; recordActiveWatchTime(document.querySelector("video"), "demo", "live")');
  h.advance(5);
  h.run('flushActiveWatchTime(document.querySelector("video"), "demo", "live"); saveProgressImmediate()');
  h.callbacks.shift()();
  const sessions = h.messages.filter(message => message.type === 'idb-record-watch-session');
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].watchSession.seconds, 5);
  assert.equal(h.messages.find(message => message.type === 'idb-record-playback').sample.streamState, 'live');
});


test('a delayed settings callback keeps the original playback sample time', () => {
  const h = harness();
  h.run('ghostModeActive = false; saveProgressImmediate()');
  h.advance(5);
  h.callbacks.shift()();
  const sample = h.messages.find(message => message.type === 'idb-record-playback').sample;
  assert.equal(sample.sampleAt, 1000);
});


test('rewinding via seeked resets watch clock anchor so subsequent playback is recorded', () => {
  const h = harness();
  h.run('ghostModeActive = false; attachVideoLifecycleListeners()');
  h.video.currentTime = 50;
  h.run('saveProgress()');
  h.advance(4);
  h.run('saveProgress()');
  h.video.currentTime = 40;
  h.listeners.seeked();
  h.advance(6);
  h.run('flushActiveWatchTime(document.querySelector("video"), "demo", getVideoStreamState())');
  const sessions = h.messages.filter(m => m.type === 'idb-record-watch-session');
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].watchSession.seconds, 10);
});

test('pause saves progress when playback advanced and saveProgressSync dispatches synchronously', () => {
  const h = harness();
  h.run('ghostModeActive = false; attachVideoLifecycleListeners()');
  h.video.currentTime = 12;
  h.listeners.pause();
  h.callbacks.splice(0).forEach(cb => cb());
  assert.equal(h.messages.filter(m => m.type === 'idb-record-playback').length, 1);

  h.video.currentTime = 24;
  h.run('saveProgressSync()');
  const samples = h.messages.filter(m => m.type === 'idb-record-playback').map(m => m.sample);
  assert.equal(samples.length, 2);
  assert.equal(samples[1].currentTime, 24);
});
