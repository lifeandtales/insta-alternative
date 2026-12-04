// Walk GIF blocks so a single-frame GIF still exports as an image.
export function isAnimatedStoryGif(bytes) {
    if(bytes.length<13||String.fromCharCode(...bytes.subarray(0,6)).match(/^GIF8[79]a$/)===null)return false;
    const tableSize=flags=>flags&128?3*(2**((flags&7)+1)):0;
    let offset=13+tableSize(bytes[10]),frames=0;
    while(offset<bytes.length){
        const block=bytes[offset++];
        if(block===0x2c){
            if(offset+9>=bytes.length)return false;
            if(++frames>1)return true;
            offset+=9+tableSize(bytes[offset+8])+1;
        }else if(block===0x21)offset++;
        else return false;
        while(offset<bytes.length){
            const size=bytes[offset++];
            if(!size)break;
            offset+=size;
        }
    }
    return false;
}

export async function readStoryGif(url,signal,expectGif=false){
    if(!expectGif&&!/^(blob:|data:image\/gif[;,])|\.gif(?:[?#]|$)/i.test(url))return null;
    const response=await fetch(url,{signal});
    if(!response.ok)throw new Error('Could not load the Story GIF.');
    if(!expectGif&&response.headers.get('Content-Type')?.split(';')[0]!=='image/gif'&&!/\.gif(?:[?#]|$)/i.test(url))return null;
    const data=new Uint8Array(await response.arrayBuffer());
    return isAnimatedStoryGif(data)?data:null;
}

export async function openStoryGifFrames(data){
    if(typeof ImageDecoder==='undefined')return null;
    const decoder=new ImageDecoder({type:'image/gif',data});
    let frame, index=0, end=0, duration=0, frameCount;
    try{
        await decoder.tracks.ready;
        frameCount=decoder.tracks.selectedTrack?.frameCount;
        if(!frameCount)throw new Error('This browser could not decode the Story GIF.');
    }catch(error){decoder.close();throw error;}
    return {
        async at(seconds){
            const elapsed=seconds*1_000_000;
            let time=duration?elapsed%duration:elapsed;
            if(duration&&time<(frame?.timestamp??0))index=end=0;
            while(!frame||time>=end){
                if(index===frameCount){
                    duration=end;
                    time=elapsed%duration;
                    index=end=0;
                }
                const {image}=await decoder.decode({frameIndex:index++});
                frame?.close();
                frame=image;
                end=image.timestamp+Math.max(10_000,image.duration||100_000);
            }
            return frame;
        },
        close(){frame?.close();decoder.close();}
    };
}
