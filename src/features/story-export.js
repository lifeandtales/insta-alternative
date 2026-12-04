import { state } from '../core/state.js';
import { mayInteract } from '../core/social.js';
import { storyComposition, compositionMediaStyle, storyVideoRange, paintStoryDrawing } from './story-composition.js';
import { showShareFeedback } from '../components/feedback.js';
import { getStoryFontStyle, transformStoryText } from './story-fonts.js';
import { readGifsSoItem } from '../core/gifs-so.js';
import { isAnimatedStoryGif, openStoryGifFrames, readStoryGif } from './story-gif-export.js';
import { getSupabaseClient } from '../storage/supabase.js';
import { closeTools } from './story-tools.js';
import { downloadStoryFile } from './story-download.js';

const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
let operation;

// Export the original pixel dimensions (swapped for portrait/landscape turns),
// without the Story UI/background. At arbitrary angles, crop corners inside the
// actual media and render that crop into the original-size output frame.
export function storyExportGeometry(width,height,rotation=0,video=false){
    if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)throw new Error('Media dimensions are unavailable.');
    const radians=rotation*Math.PI/180,c=Math.abs(Math.cos(radians)),s=Math.abs(Math.sin(radians));
    const quarter=((Math.round(rotation/90)%4)+4)%4;
    const outWidth=quarter%2?height:width,outHeight=quarter%2?width:height,ratio=outWidth/outHeight;
    const contentHeight=Math.min(width/(ratio*c+s),height/(ratio*s+c)),contentWidth=contentHeight*ratio;
    return {width:Math.max(1,Math.round(outWidth)),height:Math.max(1,Math.round(outHeight)),contentWidth,contentHeight,scale:outWidth/contentWidth};
}
export function storyExportMime(Recorder){
    return ['video/mp4;codecs=avc1.42E01E,mp4a.40.2','video/mp4','video/webm;codecs=vp9,opus','video/webm;codecs=vp8,opus','video/webm'].find(type=>Recorder?.isTypeSupported?.(type))||'';
}
const check=signal=>{if(signal.aborted)throw new DOMException('Export cancelled.','AbortError');};
function waitForMedia(media,event,signal){
    return new Promise((resolve,reject)=>{
        let timer;
        const clean=()=>{clearTimeout(timer);media.removeEventListener(event,done);media.removeEventListener('error',fail);signal.removeEventListener('abort',abort);};
        const done=()=>{clean();resolve();},fail=()=>{clean();reject(new Error('This browser could not decode the source media. Try a compatible file; large/8K video may need server processing.'));},abort=()=>{clean();reject(new DOMException('Export cancelled.','AbortError'));};
        media.addEventListener(event,done,{once:true});media.addEventListener('error',fail,{once:true});signal.addEventListener('abort',abort,{once:true});
        timer=setTimeout(fail,30000);if(signal.aborted)abort();
    });
}
async function loadSource(story,signal){
    const media=document.createElement(story.type==='video'?'video':'img');
    media.crossOrigin='anonymous';
    if(story.type==='video'){media.playsInline=true;media.muted=true;media.preload='auto';}
    const loaded=waitForMedia(media,story.type==='video'?'loadeddata':'load',signal);media.src=story.media;
    try{await loaded;return media;}catch(error){media.pause?.();media.removeAttribute('src');throw error;}
}
function wrapText(context,text,maxWidth){
    const lines=[];
    for(const paragraph of String(text).split('\n')){
        let line='';
        for(const character of Array.from(paragraph)){
            if(line&&context.measureText(line+character).width>maxWidth){lines.push(line);line='';}
            line+=character;
        }
        lines.push(line);
    }
    return lines;
}
function roundedRect(ctx,x,y,width,height,radius){
    ctx.beginPath();ctx.moveTo(x+radius,y);ctx.arcTo(x+width,y,x+width,y+height,radius);ctx.arcTo(x+width,y+height,x,y+height,radius);ctx.arcTo(x,y+height,x,y,radius);ctx.arcTo(x,y,x+width,y,radius);ctx.closePath();
}
export function paintLayer(ctx,layer,stageWidth,stageHeight,asset){
    if(layer.type==='draw'){
        paintStoryDrawing(ctx,layer,stageWidth,stageHeight);return;
    }
    ctx.save();
    ctx.translate(clamp(layer.x??.5,0,1)*stageWidth,clamp(layer.y??.4,0,1)*stageHeight);ctx.rotate((layer.rotation||0)*Math.PI/180);
    if(layer.type==='gif'){
        if(asset){
            const width=clamp(layer.size||23,2,60)*stageWidth/100;
            const height=width*(asset.displayHeight||asset.videoHeight||asset.naturalHeight)/(asset.displayWidth||asset.videoWidth||asset.naturalWidth);
            ctx.drawImage(asset,-width/2,-height/2,width,height);
        }
        ctx.restore();return;
    }
    const fontSize=clamp(layer.size||7,2,25)*stageWidth/100;
    const font=getStoryFontStyle(layer.font);
    ctx.font=`${font.style} ${layer.type==='sticker'?800:font.weight} ${fontSize}px ${font.family}`;
    if('letterSpacing' in ctx)ctx.letterSpacing=`${fontSize*font.spacing}px`;
    ctx.textAlign='center';ctx.textBaseline='middle';
    const rawText=layer.type==='location'?`📍 ${layer.text||''}`:layer.text||'';
    const text=transformStoryText(rawText,font);
    const lines=wrapText(ctx,text,stageWidth*(layer.width||.9));
    const lineHeight=fontSize*1.2,height=lines.length*lineHeight;
    if(layer.type==='location'){
        const width=Math.max(...lines.map(line=>ctx.measureText(line).width))+24;
        ctx.fillStyle='#ffffffdc';roundedRect(ctx,-width/2,-height/2-8,width,height+16,10);ctx.fill();ctx.fillStyle='#21162e';
    }else if(layer.type==='sticker'){
        const width=Math.max(...lines.map(line=>ctx.measureText(line).width))+fontSize*.9;
        ctx.fillStyle=layer.background||'#9277eb';roundedRect(ctx,-width/2,-height/2-5,width,height+10,fontSize*.45);ctx.fill();
        ctx.fillStyle=layer.color||'#ffffff';ctx.shadowColor='transparent';
    }else{ctx.fillStyle=layer.color||'#ffffff';ctx.shadowColor='#000c';ctx.shadowBlur=5;ctx.shadowOffsetY=2;}
    lines.forEach((line,index)=>ctx.fillText(line,0,(index-(lines.length-1)/2)*lineHeight));ctx.restore();
}
export function paintFrame(ctx,media,story,geometry,stage,assets=new Map()){
    const edits=storyComposition(story.edits);
    const w=media.displayWidth||media.videoWidth||media.naturalWidth,h=media.displayHeight||media.videoHeight||media.naturalHeight;
    const {width:sw,height:sh,mediaWidth:mw,mediaHeight:mh,mediaLeft:ml,mediaTop:mt}=stage;
    const angle=(edits.media.rotation+edits.media.straighten)*Math.PI/180;
    const fit=edits.media.fit==='cover'?Math.max(mw/w,mh/h):Math.min(mw/w,mh/h);
    const mediaScale=fit*edits.media.zoom;
    const cx=ml+mw/2+mw*edits.media.x/100,cy=mt+mh/2+mh*edits.media.y/100;
    const sx=geometry.width/geometry.contentWidth,sy=geometry.height/geometry.contentHeight;
    ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,geometry.width,geometry.height);
    ctx.save();ctx.translate(geometry.width/2,geometry.height/2);ctx.scale(sx,sy);ctx.rotate(angle);
    ctx.filter=compositionMediaStyle(edits).filter;ctx.drawImage(media,-w/2,-h/2,w,h);ctx.restore();
    // Draw overlays in their Story coordinates, mapped to the media-only output.
    ctx.save();ctx.translate(geometry.width/2,geometry.height/2);ctx.scale(sx/mediaScale,sy/mediaScale);ctx.translate(-cx,-cy);
    ctx.save();ctx.translate(cx,cy);ctx.rotate(angle);ctx.scale(mediaScale,mediaScale);ctx.beginPath();ctx.rect(-w/2,-h/2,w,h);ctx.restore();ctx.clip();
    for(const layer of edits.layers)paintLayer(ctx,layer,sw,sh,assets.get(layer.id));
    ctx.restore();
}
async function seek(media,time,signal){
    if(Math.abs(media.currentTime-time)<.01)return;
    const moved=waitForMedia(media,'seeked',signal);media.currentTime=time;await moved;
}
async function recordStory(canvas,source,story,drawFrame,signal,onProgress,audioContext,overlays){
    if(!canvas.captureStream||typeof MediaRecorder==='undefined')throw new Error('Video export is unavailable in this browser. Try a supported browser or use the later server export.');
    const mimeType=storyExportMime(MediaRecorder);if(!mimeType)throw new Error('This browser has no supported video export format.');
    const edits=storyComposition(story.edits),stream=canvas.captureStream(30),chunks=[],audioElements=[];
    let frame,timer,recorder,visibilityHandler,recordingError;
    try{
        const range=story.type==='video'?storyVideoRange(story,source.duration):{start:0,end:Math.min(30,story.durationMs?story.durationMs/1000:30),duration:Math.min(30,story.durationMs?story.durationMs/1000:30)};
        if(story.type==='video')await seek(source,range.start,signal);
        const needsOriginal=story.type==='video'&&!edits.video.muted&&edits.video.volume>0;
        if((needsOriginal||edits.music)&&!audioContext)throw new Error('Audio export is unavailable in this browser.');
        let destination;
        const connect=(element,volume)=>{
            destination??=audioContext.createMediaStreamDestination();
            const node=audioContext.createMediaElementSource(element),gain=audioContext.createGain();gain.gain.value=volume;node.connect(gain).connect(destination);
        };
        if(needsOriginal){source.muted=false;source.volume=1;connect(source,edits.video.volume);}
        if(edits.music){
            const audio=document.createElement('audio');audio.crossOrigin='anonymous';audio.preload='auto';audioElements.push(audio);
            const loaded=waitForMedia(audio,'loadeddata',signal);audio.src=edits.music.src;await loaded;
            await seek(audio,Math.min(edits.music.start||0,Math.max(0,audio.duration-.05)),signal);connect(audio,edits.music.volume??1);
            audio.addEventListener('timeupdate',()=>{if(edits.music.end!=null&&audio.currentTime>=edits.music.end)audio.pause();});
        }
        if(destination)destination.stream.getAudioTracks().forEach(track=>stream.addTrack(track));
        check(signal);await drawFrame(0);
        recorder=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:Math.max(4000000,Math.min(100000000,Math.round(canvas.width*canvas.height*30*.16))),audioBitsPerSecond:192000});
        let resolveStop,rejectStop;
        const stopped=new Promise((resolve,reject)=>{resolveStop=resolve;rejectStop=reject;});
        // Attach an immediate rejection handler while source playback is awaited.
        stopped.catch(()=>{});
        recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data);};
        recorder.onstop=()=>resolveStop();recorder.onerror=()=>{recordingError=new Error('This browser could not encode the source resolution. No lower-resolution copy was substituted.');rejectStop(recordingError);};
        recorder.start(1000);
        const started=performance.now();
        let resolveFrames,rejectFrames;
        const frames=new Promise((resolve,reject)=>{resolveFrames=resolve;rejectFrames=reject;});frames.catch(()=>{});
        const abort=()=>rejectFrames(new DOMException('Export cancelled.','AbortError'));
        signal.addEventListener('abort',abort,{once:true});
        visibilityHandler=()=>{if(document.hidden)rejectFrames(new Error('Keep this page visible while video is exporting.'));};document.addEventListener('visibilitychange',visibilityHandler);
        timer=setTimeout(()=>rejectFrames(new Error('Video export stalled. Try a shorter or compatible source.')),(range.duration+30)*1000);
        const tick=async()=>{
            if(recordingError){rejectFrames(recordingError);return;}
            if(signal.aborted){abort();return;}
            const elapsed=story.type==='video'?source.currentTime-range.start:(performance.now()-started)/1000;
            try{await drawFrame(Math.max(0,elapsed));}catch(error){rejectFrames(error);return;}
            if(signal.aborted){abort();return;}
            onProgress(clamp(elapsed/range.duration,0,1));
            if(elapsed>=range.duration-.03||(story.type==='video'&&source.ended)){resolveFrames();return;}
            frame=requestAnimationFrame(tick);
        };
        try{
            if(story.type==='video')await source.play();
            await Promise.all([...overlays.values()].filter(asset=>asset.video).map(asset=>asset.video.play()));
            await Promise.all(audioElements.map(audio=>audio.play()));
            frame=requestAnimationFrame(tick);await frames;
        }finally{signal.removeEventListener('abort',abort);}
        recorder.stop();await stopped;check(signal);
        const blob=new Blob(chunks,{type:recorder.mimeType||mimeType});if(!blob.size)throw new Error('Video export produced an empty file.');
        return blob;
    }finally{
        cancelAnimationFrame(frame);clearTimeout(timer);if(visibilityHandler)document.removeEventListener('visibilitychange',visibilityHandler);
        source.pause?.();audioElements.forEach(audio=>{audio.pause();audio.removeAttribute('src');});
        if(recorder&&recorder.state!=='inactive')recorder.stop();stream.getTracks().forEach(track=>track.stop());
    }
}

async function loadGifOverlay(layer,signal){
    const gif=readGifsSoItem(layer.gif);
    if(!gif)throw new Error('This Story contains an unavailable GIF.');
    const loadAsset=async (url,type)=>{
        let file;
        try{
            const response=await fetch(url,{signal});
            if(response.ok)file=await response.blob();
        }catch(error){if(signal.aborted)throw error;}
        if(!file){
            const client=await getSupabaseClient();
            check(signal);
            const {data,error}=await client.functions.invoke('gif-search',{
                body:{scope:'story-asset',url},signal
            });
            check(signal);
            if(error||!(data instanceof Blob)||!data.size)throw new Error('Could not load the GIF for gallery export.');
            file=data;
        }
        return new Blob([file],{type});
    };
    const file=await loadAsset(gif.gifUrl,'image/gif');
    const gifData=new Uint8Array(await file.arrayBuffer());
    const animated=isAnimatedStoryGif(gifData);
    if(animated){
        let frames;
        try{frames=await openStoryGifFrames(gifData);}catch(error){if(!gif.mp4Url)throw error;}
        if(frames)return { animated:true, ...frames };
        if(!gif.mp4Url)throw new Error('Animated GIF export is unavailable in this browser. Try Chrome or Android.');
    }
    const url=URL.createObjectURL(animated?await loadAsset(gif.mp4Url,'video/mp4'):file);
    try{
        const asset=await loadSource({type:animated?'video':'image',media:url},signal);
        if(animated)asset.loop=true;
        return { animated, video:animated?asset:null, at:()=>asset, close(){asset.pause?.();asset.removeAttribute('src');URL.revokeObjectURL(url);} };
    }catch(error){URL.revokeObjectURL(url);throw error;}
}

export async function buildStoryExport(story,stage,signal,onProgress=()=>{},audioContext=null){
    const source=await loadSource(story,signal);
    const overlays=new Map();
    let baseFrames;
    try{
        check(signal);await document.fonts?.ready;check(signal);
        const edits=storyComposition(story.edits);
        if(story.type==='image'){
            const data=await readStoryGif(story.media,signal);
            if(data){
                baseFrames=await openStoryGifFrames(data);
                if(!baseFrames)throw new Error('Animated GIF export is unavailable in this browser. Try Chrome or Android.');
            }
        }
        for(const layer of edits.layers){
            if(layer.type==='gif')overlays.set(layer.id,await loadGifOverlay(layer,signal));
        }
        const video=story.type==='video'||Boolean(edits.music)||Boolean(baseFrames)||[...overlays.values()].some(asset=>asset.animated);
        const geometry=storyExportGeometry(source.videoWidth||source.naturalWidth,source.videoHeight||source.naturalHeight,edits.media.rotation+edits.media.straighten,video);
        const canvas=document.createElement('canvas');canvas.width=geometry.width;canvas.height=geometry.height;
        const context=canvas.getContext('2d');if(!context)throw new Error('Image export is unavailable.');
        // Do not silently export an unfiltered source on a browser lacking Canvas filters.
        if(!('filter' in context)&&compositionMediaStyle(edits).filter!==compositionMediaStyle({}).filter)throw new Error('This browser cannot export these filters. Use a browser with Canvas filter support.');
        const frame = stage || {width:geometry.width,height:geometry.height,mediaWidth:geometry.width,
            mediaHeight:geometry.height,mediaLeft:0,mediaTop:0};
        const drawFrame=async elapsed=>{
            const image=baseFrames?await baseFrames.at(elapsed):source;
            const assets=new Map();
            for(const [id,asset] of overlays)assets.set(id,await asset.at(elapsed));
            check(signal);paintFrame(context,image,story,geometry,frame,assets);
        };
        let blob;
        if(video)blob=await recordStory(canvas,source,story,drawFrame,signal,onProgress,audioContext,overlays);
        else{
            await drawFrame(0);
            blob=await new Promise((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(new Error('Image export failed. Try a smaller image.')),'image/png'));
        }
        check(signal);return {blob,width:geometry.width,height:geometry.height};
    }finally{baseFrames?.close();for(const asset of overlays.values())asset.close();source.pause?.();source.removeAttribute('src');}
}
async function startGalleryExport(button) {
    if (operation || !mayInteract() || !state.pendingStoryMedia) return;
    const stage = document.querySelector('.story-selected-preview');
    const media = stage.querySelector(':scope > img, :scope > video, .story-repost-drag-frame > img, .story-repost-drag-frame > video, .story-reposted-card > img, .story-reposted-card > video');
    if (!media) return;
    const box = stage.getBoundingClientRect();
    const mapping = {width:box.width,height:box.height,mediaWidth:media.clientWidth,mediaHeight:media.clientHeight,mediaLeft:media.offsetLeft,mediaTop:media.offsetTop};
    const story = {...state.pendingStoryMedia,edits:storyComposition(state.pendingStoryMedia.edits)};
    const controller = new AbortController();
    const owner = state.signedInAccountId;
    const canSave = () => operation === controller && owner === state.signedInAccountId && mayInteract();
    operation = controller;
    button.disabled = true;
    closeTools();

    let audioContext;
    try {
        if (story.type==='video' || story.edits.music) {
            const Audio = window.AudioContext || window.webkitAudioContext;
            if (Audio) {
                audioContext = new Audio();
                audioContext.resume().catch(()=>{});
            }
        }
        const {blob} = await buildStoryExport(story,mapping,controller.signal,undefined,audioContext);
        const message = await downloadStoryFile(blob,controller.signal,canSave);
        if (canSave()) showShareFeedback(message);
    } catch (error) {
        if (canSave() && error.name !== 'AbortError') showShareFeedback(error.message || 'Could not save the Story.');
    } finally {
        if (audioContext) await audioContext.close().catch(()=>{});
        operation = null;
        button.disabled = false;
    }
}

export function registerStoryExportEvents() {
    document.addEventListener('click',event=>{
        const button=event.target.closest('.story-export-open');
        if(button)void startGalleryExport(button);
    });
    document.addEventListener('account-deletion-lock',()=>operation?.abort());
    window.addEventListener('pagehide',()=>operation?.abort());
}
