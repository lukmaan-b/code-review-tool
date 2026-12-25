//! Reads Git objects from packs and loose files. The host supplies bytes; nothing here touches a file system.
//!
//! Calls return `OK`, `MISSING` (the result is the 20-byte id the host should load, then retry) or `FAILED`
//! (the result is a message).
mod diff;

use std::cell::RefCell;
use std::collections::{BinaryHeap, HashMap, HashSet};
use std::rc::Rc;

type Oid = [u8; 20];

const OK: u32 = 0;
const MISSING: u32 = 1;
const FAILED: u32 = 2;

const COMMIT: u8 = 1;
const TREE: u8 = 2;
const TAG: u8 = 4;

const CHUNK: usize = 128 * 1024;
const MAX_CHUNKS: usize = 256;
const MAX_CACHE: usize = 64 * 1024 * 1024;

// A folder someone else made can hold anything, so these stop a small file from using all the memory or the stack.
const MAX_OBJECT: usize = 256 * 1024 * 1024;
const MAX_LISTING: usize = 128 * 1024 * 1024;
const MAX_FOLDERS: usize = 2_000_000;
const MAX_DEPTH: usize = 500;
/// How many packs a chain of deltas, or tags of tags, can go through.
const MAX_HOPS: usize = 50;
/// Git itself never makes chains longer than 4095.
const MAX_CHAIN: usize = 5000;
/// The host looks for this message.
const TOO_LARGE: &str = "too large";

enum Stop {
    Missing(Oid),
    Failed(String),
}
type Res<T> = Result<T, Stop>;
fn bad<T>(m: impl Into<String>) -> Res<T> {
    Err(Stop::Failed(m.into()))
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "host")]
extern "C" {
    /// Copies `len` bytes at `offset` of the pack into `ptr`. Returns 0 if the pack can't be read.
    fn read_pack(pack: u32, offset: f64, len: u32, ptr: *mut u8) -> u32;
}
#[cfg(not(target_arch = "wasm32"))]
unsafe fn read_pack(pack: u32, offset: f64, len: u32, ptr: *mut u8) -> u32 {
    tests::read_pack(pack, offset, len, ptr)
}

struct Pack {
    idx: Vec<u8>,
    count: usize,
    size: u64,
    /// Every object's start, sorted, so an entry's end is the next start.
    starts: Vec<u64>,
}

impl Pack {
    fn new(idx: Vec<u8>, size: u64) -> Res<Self> {
        if idx.len() < 1032 || idx[..8] != [0xff, b't', b'O', b'c', 0, 0, 0, 2] {
            return bad("unsupported pack index");
        }
        let count = be32(&idx, 8 + 255 * 4) as usize;
        // Dividing can't overflow, unlike multiplying a count that came from the file.
        if (idx.len() - 1032) / 28 < count {
            return bad("truncated pack index");
        }
        let mut p = Pack { idx, count, size, starts: Vec::new() };
        let mut starts = (0..count).map(|i| p.offset(i)).collect::<Res<Vec<u64>>>()?;
        starts.sort_unstable();
        starts.push(size.saturating_sub(20));
        p.starts = starts;
        Ok(p)
    }
    fn offset(&self, i: usize) -> Res<u64> {
        let v = be32(&self.idx, 1032 + self.count * 24 + i * 4);
        if v & 0x8000_0000 == 0 {
            return Ok(v as u64);
        }
        let large = &self.idx[1032 + self.count * 28..];
        match large.chunks_exact(8).nth((v & 0x7fff_ffff) as usize) {
            Some(b) => Ok(u64::from_be_bytes(b.try_into().unwrap())),
            None => bad("truncated pack index"),
        }
    }
    fn find(&self, id: &Oid) -> Res<Option<u64>> {
        let b = id[0] as usize;
        let mut lo = if b == 0 { 0 } else { be32(&self.idx, 8 + (b - 1) * 4) as usize };
        let mut hi = (be32(&self.idx, 8 + b * 4) as usize).min(self.count);
        while lo < hi {
            let mid = (lo + hi) / 2;
            let at = 1032 + mid * 20;
            match self.idx[at..at + 20].cmp(&id[..]) {
                std::cmp::Ordering::Equal => return self.offset(mid).map(Some),
                std::cmp::Ordering::Less => lo = mid + 1,
                std::cmp::Ordering::Greater => hi = mid,
            }
        }
        Ok(None)
    }
}

fn be32(b: &[u8], at: usize) -> u32 {
    u32::from_be_bytes(b[at..at + 4].try_into().unwrap())
}

type Object = (u8, Rc<Vec<u8>>);

#[derive(Default)]
struct Store {
    packs: Vec<Pack>,
    loose: HashMap<Oid, Object>,
    absent: HashSet<Oid>,
    chunks: HashMap<(u32, u64), Rc<Vec<u8>>>,
    cache: HashMap<(u32, u64), Object>,
    cached: usize,
    result: Vec<u8>,
}

impl Store {
    fn bytes(&mut self, pack: u32, from: u64, to: u64) -> Res<Vec<u8>> {
        if to - from > MAX_OBJECT as u64 {
            return bad(TOO_LARGE);
        }
        let size = self.packs[pack as usize].size;
        let mut out = Vec::with_capacity((to - from) as usize);
        let mut at = from;
        while at < to {
            let n = at / CHUNK as u64;
            let start = n * CHUNK as u64;
            let chunk = match self.chunks.get(&(pack, n)) {
                Some(c) => c.clone(),
                None => {
                    if self.chunks.len() >= MAX_CHUNKS {
                        self.chunks.clear();
                    }
                    let mut buf = vec![0u8; (size - start).min(CHUNK as u64) as usize];
                    if unsafe { read_pack(pack, start as f64, buf.len() as u32, buf.as_mut_ptr()) } == 0 {
                        return bad("a pack file can't be read");
                    }
                    let c = Rc::new(buf);
                    self.chunks.insert((pack, n), c.clone());
                    c
                }
            };
            let end = (start + chunk.len() as u64).min(to);
            out.extend_from_slice(&chunk[(at - start) as usize..(end - start) as usize]);
            at = end;
        }
        Ok(out)
    }

    fn get(&mut self, id: &Oid) -> Res<Object> {
        self.find(id, 0)
    }

    fn find(&mut self, id: &Oid, hops: usize) -> Res<Object> {
        if hops > MAX_HOPS {
            return bad("bad delta base");
        }
        if let Some(o) = self.loose.get(id) {
            return Ok(o.clone());
        }
        for p in 0..self.packs.len() {
            if let Some(at) = self.packs[p].find(id)? {
                return self.unpack(p as u32, at, hops);
            }
        }
        Err(Stop::Missing(*id))
    }

    fn unpack(&mut self, pack: u32, offset: u64, hops: usize) -> Res<Object> {
        let mut deltas: Vec<(u64, Vec<u8>)> = Vec::new();
        let mut held = 0;
        let mut at = offset;
        let (kind, mut data) = loop {
            // A base named by its id can lead back to an entry already passed.
            if deltas.len() > MAX_CHAIN || deltas.iter().any(|d| d.0 == at) {
                return bad("bad delta base");
            }
            if held > MAX_OBJECT {
                return bad(TOO_LARGE);
            }
            if let Some(o) = self.cache.get(&(pack, at)) {
                break o.clone();
            }
            let p = &self.packs[pack as usize];
            let end = p.starts[p.starts.partition_point(|&s| s <= at).min(p.starts.len() - 1)];
            if end <= at || end > p.size {
                return bad("bad pack offset");
            }
            let raw = self.bytes(pack, at, end)?;
            let mut i = 0;
            let mut next = || -> Res<u8> {
                i += 1;
                raw.get(i - 1).copied().map_or_else(|| bad("truncated pack entry"), Ok)
            };
            let mut c = next()?;
            let kind = (c >> 4) & 7;
            let mut size = (c & 15) as u64;
            let mut shift = 4;
            while c & 0x80 != 0 {
                c = next()?;
                size |= ((c & 0x7f) as u64).checked_shl(shift).unwrap_or(u64::MAX);
                shift += 7;
            }
            if size > MAX_OBJECT as u64 {
                return bad(TOO_LARGE);
            }
            let size = size as usize;
            held += size;
            match kind {
                1..=4 => {
                    let o = (kind, Rc::new(inflate(&raw[i..], size)?));
                    self.remember(pack, at, &o);
                    break o;
                }
                6 => {
                    c = next()?;
                    let mut back = (c & 0x7f) as u64;
                    while c & 0x80 != 0 {
                        c = next()?;
                        back = (back.saturating_add(1) << 7) | (c & 0x7f) as u64;
                    }
                    deltas.push((at, inflate(&raw[i..], size)?));
                    if back == 0 || back > at {
                        return bad("bad delta base");
                    }
                    at -= back;
                }
                7 => {
                    let Some(base) = raw.get(i..i + 20) else { return bad("truncated pack entry") };
                    let base: Oid = base.try_into().unwrap();
                    deltas.push((at, inflate(&raw[i + 20..], size)?));
                    match self.packs[pack as usize].find(&base)? {
                        Some(o) => at = o,
                        None => break self.find(&base, hops + 1)?,
                    }
                }
                _ => return bad("unknown object type"),
            }
        };
        for (at, delta) in deltas.into_iter().rev() {
            data = Rc::new(patch(&data, &delta)?);
            self.remember(pack, at, &(kind, data.clone()));
        }
        Ok((kind, data))
    }

    fn remember(&mut self, pack: u32, at: u64, o: &Object) {
        if o.1.len() > MAX_CACHE / 8 {
            return;
        }
        if self.cached > MAX_CACHE {
            self.cache.clear();
            self.cached = 0;
        }
        self.cached += o.1.len() + 64;
        self.cache.insert((pack, at), o.clone());
    }

    fn commit(&mut self, id: &Oid) -> Res<(Oid, Commit)> {
        let mut id = *id;
        for _ in 0..MAX_HOPS {
            let (kind, data) = self.get(&id)?;
            match kind {
                COMMIT => return Commit::parse(&data).map(|c| (id, c)),
                TAG => id = field(&data, b"object ").ok_or(Stop::Failed("bad tag".into()))?,
                _ => return bad("not a commit"),
            }
        }
        bad("bad tag")
    }

    /// Nothing when the host has already looked for the commit and it isn't there, as at the end of a shallow clone.
    fn commit_if_present(&mut self, id: &Oid) -> Res<Option<(Oid, Commit)>> {
        match self.commit(id) {
            Err(Stop::Missing(m)) if self.absent.contains(&m) => Ok(None),
            r => r.map(Some),
        }
    }

    fn tree(&mut self, id: &Oid) -> Res<Vec<Entry>> {
        if *id == [0; 20] {
            return Ok(Vec::new());
        }
        let (kind, data) = self.get(id)?;
        if kind != TREE {
            return bad("not a tree");
        }
        let mut out = Vec::new();
        let mut rest = &data[..];
        while !rest.is_empty() {
            let (Some(sp), Some(nul)) = (rest.iter().position(|&c| c == b' '), rest.iter().position(|&c| c == 0)) else {
                return bad("bad tree");
            };
            if sp > nul || rest.len() < nul + 21 {
                return bad("bad tree");
            }
            let name = &rest[sp + 1..nul];
            if matches!(name, b"" | b"." | b".." | b".git") || name.contains(&b'/') {
                return bad("bad tree");
            }
            out.push(Entry {
                kind: match &rest[..sp] {
                    b"40000" => Kind::Dir,
                    b"160000" => Kind::Module,
                    _ => Kind::File,
                },
                name: name.to_vec(),
                id: rest[nul + 1..nul + 21].try_into().unwrap(),
            });
            rest = &rest[nul + 21..];
        }
        Ok(out)
    }

    /// Writes `path NUL old-id new-id` for every file that differs; an all-zero id means the file is absent.
    fn compare(&mut self, a: &Oid, b: &Oid) -> Res<Vec<u8>> {
        let mut out = Vec::new();
        self.compare_folder(a, b, b"", (0, &mut 0), &mut out)?;
        Ok(out)
    }

    fn compare_folder(&mut self, a: &Oid, b: &Oid, prefix: &[u8], (depth, visited): (usize, &mut usize), out: &mut Vec<u8>) -> Res<()> {
        if a == b {
            return Ok(());
        }
        *visited += 1;
        if depth > MAX_DEPTH {
            return bad("folders are nested too deeply");
        }
        if *visited > MAX_FOLDERS || out.len() > MAX_LISTING {
            return bad("too many files to show");
        }
        let mut names: HashMap<Vec<u8>, [Option<(Kind, Oid)>; 2]> = HashMap::new();
        for (side, id) in [a, b].into_iter().enumerate() {
            for e in self.tree(id)? {
                names.entry(e.name).or_default()[side] = Some((e.kind, e.id));
            }
        }
        let mut names: Vec<_> = names.into_iter().filter(|(_, s)| s[0] != s[1]).collect();
        names.sort_unstable_by(|x, y| x.0.cmp(&y.0));
        for (name, sides) in names {
            let pick = |k: Kind| sides.map(|s| s.filter(|e| e.0 == k).map_or([0; 20], |e| e.1));
            let mut path = prefix.to_vec();
            path.extend_from_slice(&name);
            let [x, y] = pick(Kind::File);
            if x != y {
                out.extend_from_slice(&path);
                out.push(0);
                out.extend_from_slice(&x);
                out.extend_from_slice(&y);
            }
            let [x, y] = pick(Kind::Dir);
            path.push(b'/');
            self.compare_folder(&x, &y, &path, (depth + 1, &mut *visited), out)?;
        }
        Ok(())
    }

    /// Newest first. Each record is `id SP parents SP time SP author NUL subject LF`, parents joined by commas.
    fn log(&mut self, tips: &[Oid], limit: usize) -> Res<Vec<u8>> {
        let mut heap = BinaryHeap::new();
        let mut seen = HashSet::new();
        let mut push = |s: &mut Self, id: &Oid, heap: &mut BinaryHeap<_>, tip: bool| -> Res<()> {
            if !seen.insert(*id) {
                return Ok(());
            }
            match s.commit_if_present(id) {
                Err(Stop::Failed(_)) if tip => {}
                r => heap.extend(r?.map(|(id, c)| (c.time, id))),
            }
            Ok(())
        };
        for t in tips {
            push(self, t, &mut heap, true)?;
        }
        let mut out = Vec::new();
        let mut done = HashSet::new();
        while let Some((time, id)) = heap.pop() {
            if done.len() >= limit {
                break;
            }
            if !done.insert(id) {
                continue;
            }
            let (_, c) = self.commit(&id)?;
            out.extend(hex(&id).bytes());
            out.push(b' ');
            out.extend(c.parents.iter().map(hex).collect::<Vec<_>>().join(",").bytes());
            out.extend(format!(" {time} ").bytes());
            out.extend_from_slice(&c.author);
            out.push(0);
            out.extend_from_slice(&c.subject);
            out.push(b'\n');
            for p in &c.parents {
                push(self, p, &mut heap, false)?;
            }
        }
        Ok(out)
    }

    /// The newest commit reachable from both, or nothing for unrelated histories.
    fn merge_base(&mut self, a: &Oid, b: &Oid) -> Res<Vec<u8>> {
        let mut flags: HashMap<Oid, u8> = HashMap::new();
        let mut heap = BinaryHeap::new();
        for (id, f) in [(a, 1u8), (b, 2)] {
            let (id, c) = self.commit(id)?;
            *flags.entry(id).or_default() |= f;
            heap.push((c.time, id));
        }
        while let Some((_, id)) = heap.pop() {
            let f = flags[&id];
            if f == 3 {
                return Ok(id.to_vec());
            }
            let (_, c) = self.commit(&id)?;
            for p in c.parents {
                let e = flags.entry(p).or_default();
                if *e | f != *e {
                    *e |= f;
                    heap.extend(self.commit_if_present(&p)?.map(|(_, c)| (c.time, p)));
                }
            }
        }
        Ok(Vec::new())
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    File,
    Dir,
    Module,
}
struct Entry {
    kind: Kind,
    name: Vec<u8>,
    id: Oid,
}

struct Commit {
    tree: Oid,
    parents: Vec<Oid>,
    time: i64,
    author: Vec<u8>,
    subject: Vec<u8>,
}

impl Commit {
    fn parse(data: &[u8]) -> Res<Commit> {
        let Some(tree) = field(data, b"tree ") else { return bad("bad commit") };
        let mut c = Commit { tree, parents: Vec::new(), time: 0, author: Vec::new(), subject: Vec::new() };
        let mut lines = data.split(|&b| b == b'\n');
        for l in lines.by_ref() {
            if l.is_empty() {
                break;
            } else if l.starts_with(b"parent ") {
                c.parents.extend(field(l, b"parent "));
            } else if let Some(a) = l.strip_prefix(b"author ") {
                let end = a.iter().position(|&b| b == b'<').unwrap_or(a.len());
                c.author = a[..end].trim_ascii().to_vec();
            } else if let Some(a) = l.strip_prefix(b"committer ") {
                let tail = a.rsplit(|&b| b == b'>').next().unwrap_or(b"");
                let time = tail.trim_ascii_start().split(|&b| b == b' ').next().unwrap_or(b"");
                c.time = std::str::from_utf8(time).ok().and_then(|t| t.parse().ok()).unwrap_or(0);
            }
        }
        // A title can wrap over several lines; it ends at the first blank one.
        let title = lines.map(|l| l.trim_ascii_end()).skip_while(|l| l.is_empty()).take_while(|l| !l.is_empty());
        c.subject = title.collect::<Vec<_>>().join(&b' ');
        Ok(c)
    }
}

fn field(data: &[u8], name: &[u8]) -> Option<Oid> {
    unhex(data.strip_prefix(name)?.get(..40)?)
}
fn unhex(s: &[u8]) -> Option<Oid> {
    let mut o = [0; 20];
    for (i, b) in o.iter_mut().enumerate() {
        let d = |c: u8| (c as char).to_digit(16);
        *b = (d(s[i * 2])? * 16 + d(s[i * 2 + 1])?) as u8;
    }
    Some(o)
}
fn hex(id: &Oid) -> String {
    let digit = |n: u8| char::from(b"0123456789abcdef"[n as usize]);
    id.iter().flat_map(|b| [digit(b >> 4), digit(b & 15)]).collect()
}

fn inflate(data: &[u8], size: usize) -> Res<Vec<u8>> {
    match miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(data, size.max(1)) {
        Ok(v) if v.len() == size => Ok(v),
        _ => bad("corrupt object"),
    }
}

/// Unpacks a whole loose object, whose size is only known from its contents.
fn inflate_loose(data: &[u8]) -> Res<Vec<u8>> {
    use miniz_oxide::inflate::{decompress_to_vec_zlib_with_limit, TINFLStatus};
    decompress_to_vec_zlib_with_limit(data, MAX_OBJECT)
        .or_else(|e| bad(if e.status == TINFLStatus::HasMoreOutput { TOO_LARGE } else { "corrupt object" }))
}

fn patch(base: &[u8], delta: &[u8]) -> Res<Vec<u8>> {
    fn run(base: &[u8], delta: &[u8]) -> Option<Vec<u8>> {
        let mut it = delta.iter().copied();
        let mut size = || {
            let (mut n, mut shift) = (0usize, 0u32);
            loop {
                let c = it.next()?;
                n |= ((c & 0x7f) as usize).checked_shl(shift)?;
                shift += 7;
                if c & 0x80 == 0 {
                    return Some(n);
                }
            }
        };
        if size()? != base.len() {
            return None;
        }
        let want = size()?;
        if want > MAX_OBJECT {
            return None;
        }
        let mut out = Vec::with_capacity(want.min(1 << 24));
        while let Some(op) = it.next() {
            if op & 0x80 != 0 {
                let mut take = |bits: u8, n: u8| -> Option<usize> {
                    let mut v = 0;
                    for i in 0..n {
                        if bits & (1 << i) != 0 {
                            v |= (it.next()? as usize) << (8 * i);
                        }
                    }
                    Some(v)
                };
                let from = take(op & 15, 4)?;
                let len = take((op >> 4) & 7, 3)?;
                let len = if len == 0 { 0x10000 } else { len };
                if len > want - out.len() {
                    return None;
                }
                out.extend_from_slice(base.get(from..from.checked_add(len)?)?);
            } else {
                if op == 0 {
                    return None;
                }
                if op as usize > want - out.len() {
                    return None;
                }
                for _ in 0..op {
                    out.push(it.next()?);
                }
            }
        }
        (out.len() == want).then_some(out)
    }
    run(base, delta).map_or_else(|| bad("corrupt delta"), Ok)
}

thread_local!(static STORE: RefCell<Store> = RefCell::default());

fn call(f: impl FnOnce(&mut Store) -> Res<Vec<u8>>) -> u32 {
    STORE.with_borrow_mut(|s| {
        let (code, result) = match f(s) {
            Ok(v) => (OK, v),
            Err(Stop::Missing(id)) => (MISSING, id.to_vec()),
            Err(Stop::Failed(m)) => (FAILED, m.into_bytes()),
        };
        s.result = result;
        code
    })
}

/// # Safety
/// `ptr` must come from `alloc(len)`; ownership passes back here.
unsafe fn take(ptr: *mut u8, len: usize) -> Vec<u8> {
    Vec::from_raw_parts(ptr, len, len)
}
fn ids(v: Vec<u8>) -> Vec<Oid> {
    v.chunks_exact(20).map(|c| c.try_into().unwrap()).collect()
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()) as *mut u8
}
#[no_mangle]
pub extern "C" fn result_ptr() -> *const u8 {
    STORE.with_borrow(|s| s.result.as_ptr())
}
#[no_mangle]
pub extern "C" fn result_len() -> usize {
    STORE.with_borrow(|s| s.result.len())
}
#[no_mangle]
pub unsafe extern "C" fn add_pack(idx: *mut u8, len: usize, size: f64) -> u32 {
    let idx = take(idx, len);
    call(|s| {
        s.packs.push(Pack::new(idx, size as u64)?);
        Ok(Vec::new())
    })
}
/// Adds a loose object file. The input is the 20-byte id followed by the file; only the id means it doesn't exist.
#[no_mangle]
pub unsafe extern "C" fn add_loose(ptr: *mut u8, len: usize) -> u32 {
    let v = take(ptr, len);
    call(|s| {
        let id: Oid = v[..20].try_into().unwrap();
        if v.len() == 20 {
            s.absent.insert(id);
            return Ok(Vec::new());
        }
        let raw = inflate_loose(&v[20..])?;
        let Some(nul) = raw.iter().position(|&c| c == 0) else { return bad("corrupt object") };
        let kind = match raw[..nul].split(|&c| c == b' ').next() {
            Some(b"commit") => COMMIT,
            Some(b"tree") => TREE,
            Some(b"tag") => TAG,
            _ => 3,
        };
        s.loose.insert(id, (kind, Rc::new(raw[nul + 1..].to_vec())));
        Ok(Vec::new())
    })
}
#[no_mangle]
pub unsafe extern "C" fn read_blob(id: *mut u8, len: usize) -> u32 {
    let id = ids(take(id, len));
    call(|s| Ok(s.get(&id[0])?.1.to_vec()))
}
/// Compares two commits. An all-zero id stands for an empty tree.
#[no_mangle]
pub unsafe extern "C" fn compare(ptr: *mut u8, len: usize) -> u32 {
    let v = ids(take(ptr, len));
    call(|s| {
        let mut trees = [[0; 20]; 2];
        for (t, id) in trees.iter_mut().zip(&v) {
            if *id != [0; 20] {
                *t = s.commit(id)?.1.tree;
            }
        }
        s.compare(&trees[0], &trees[1])
    })
}
#[no_mangle]
pub unsafe extern "C" fn log(tips: *mut u8, len: usize, limit: usize) -> u32 {
    let tips = ids(take(tips, len));
    call(|s| s.log(&tips, limit))
}
#[no_mangle]
pub unsafe extern "C" fn merge_base(ptr: *mut u8, len: usize) -> u32 {
    let v = ids(take(ptr, len));
    call(|s| s.merge_base(&v[0], &v[1]))
}
/// Diffs two texts stored back to back; the result is little-endian `[old, old_len, new, new_len]` groups.
#[no_mangle]
pub unsafe extern "C" fn diff_lines(ptr: *mut u8, len: usize, split: usize) -> u32 {
    let v = take(ptr, len);
    call(|_| Ok(diff::diff(&v[..split], &v[split..]).iter().flatten().flat_map(|n| n.to_le_bytes()).collect()))
}

#[cfg(not(any(test, target_arch = "wasm32")))]
mod tests {
    pub unsafe fn read_pack(_: u32, _: f64, _: u32, _: *mut u8) -> u32 {
        unimplemented!()
    }
}
#[cfg(test)]
mod tests;
