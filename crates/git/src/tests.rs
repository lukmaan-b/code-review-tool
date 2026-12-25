//! Hand-made packs and trees that Git itself would never write, but a cloned folder could contain.
use super::*;
use miniz_oxide::deflate::compress_to_vec_zlib;

thread_local!(static PACKS: RefCell<Vec<Vec<u8>>> = RefCell::default());

pub unsafe fn read_pack(pack: u32, offset: f64, len: u32, ptr: *mut u8) -> u32 {
    PACKS.with_borrow(|all| {
        let data = &all[pack as usize][offset as usize..][..len as usize];
        std::ptr::copy_nonoverlapping(data.as_ptr(), ptr, data.len());
    });
    1
}

fn id(n: u8) -> Oid {
    [n; 20]
}
fn entry(kind: u8, size: usize, base: &[u8], body: &[u8]) -> Vec<u8> {
    let mut out = vec![(kind << 4) | (size & 15) as u8];
    let mut rest = size >> 4;
    while rest > 0 {
        *out.last_mut().unwrap() |= 0x80;
        out.push((rest & 127) as u8);
        rest >>= 7;
    }
    out.extend_from_slice(base);
    out.extend(compress_to_vec_zlib(body, 6));
    out
}
fn whole(kind: u8, body: &[u8]) -> Vec<u8> {
    entry(kind, body.len(), &[], body)
}
fn on(base: u8, delta: &[u8]) -> Vec<u8> {
    entry(7, delta.len(), &id(base), delta)
}
/// A pack and its index, given ids in ascending order.
fn pack(entries: &[(u8, Vec<u8>)]) -> (Vec<u8>, Vec<u8>) {
    let mut data = b"PACK\0\0\0\x02\0\0\0\0".to_vec();
    let mut idx = vec![0xff, b't', b'O', b'c', 0, 0, 0, 2];
    for b in 0..=255u8 {
        idx.extend((entries.iter().filter(|e| e.0 <= b).count() as u32).to_be_bytes());
    }
    let mut offsets = Vec::new();
    for (_, e) in entries {
        offsets.extend((data.len() as u32).to_be_bytes());
        data.extend_from_slice(e);
    }
    data.extend([0; 20]);
    for (n, _) in entries {
        idx.extend(id(*n));
    }
    idx.extend(vec![0; entries.len() * 4]);
    idx.extend(offsets);
    idx.extend([0; 40]);
    (data, idx)
}
fn store(packs: &[&[(u8, Vec<u8>)]]) -> Store {
    let mut s = Store::default();
    PACKS.with_borrow_mut(|all| all.clear());
    for p in packs {
        let (data, idx) = pack(p);
        s.packs.push(Pack::new(idx, data.len() as u64).ok().unwrap());
        PACKS.with_borrow_mut(|all| all.push(data));
    }
    s
}
fn failure<T>(r: Res<T>) -> String {
    match r {
        Err(Stop::Failed(m)) => m,
        Err(Stop::Missing(_)) => "missing".into(),
        Ok(_) => "worked".into(),
    }
}
/// Copies five bytes from the start of a five-byte base, then adds "!".
const COPY: &[u8] = &[5, 6, 0x90, 5, 1, b'!'];

#[test]
fn deltas_build_on_their_base() {
    let mut s = store(&[&[(1, whole(3, b"hello")), (2, on(1, COPY))]]);
    assert_eq!(*s.get(&id(2)).ok().unwrap().1, b"hello!");
}

#[test]
fn delta_bases_that_go_round_in_a_circle_fail() {
    let mut s = store(&[&[(1, on(2, COPY)), (2, on(1, COPY))]]);
    assert_eq!(failure(s.get(&id(1))), "bad delta base");
    // The same across two packs, where each base is looked up afresh.
    let mut s = store(&[&[(1, on(2, COPY))], &[(2, on(1, COPY))]]);
    assert_eq!(failure(s.get(&id(1))), "bad delta base");
}

#[test]
fn a_small_file_cannot_ask_for_huge_memory() {
    let mut s = store(&[&[(1, entry(3, usize::MAX >> 8, &[], b"x"))]]);
    assert_eq!(failure(s.get(&id(1))), TOO_LARGE);
    // Each two-byte instruction copies 64 KB.
    let base = vec![7; 0x10000];
    let mut delta = vec![0x80, 0x80, 4, 5];
    delta.extend([0x80; 4000]);
    assert!(patch(&base, &delta).is_err());
    assert!(patch(&[], &[0, 0xff, 0xff, 0xff, 0xff, 0x7f, 1, b'x']).is_err());
}

#[test]
fn a_damaged_index_is_refused() {
    let (data, idx) = pack(&[(1, whole(3, b"x"))]);
    for cut in [0, 8, 1031, 1040, idx.len() - 41] {
        assert!(Pack::new(idx[..cut].to_vec(), data.len() as u64).is_err(), "{cut}");
    }
    // A count that overflows 32 bits when multiplied by the size of an entry.
    let mut lying = idx.clone();
    lying[8 + 255 * 4..8 + 256 * 4].copy_from_slice(&0x9249_2493u32.to_be_bytes());
    assert_eq!(failure(Pack::new(lying, data.len() as u64)), "truncated pack index");
    // An offset outside the pack.
    let mut lying = idx.clone();
    let at = 1032 + 24;
    lying[at..at + 4].copy_from_slice(&0x7fff_ffffu32.to_be_bytes());
    let mut s = store(&[&[(1, whole(3, b"x"))]]);
    s.packs[0] = Pack::new(lying, data.len() as u64).ok().unwrap();
    assert_eq!(failure(s.get(&id(1))), "bad pack offset");
}

fn tree(entries: &[(&str, &str, u8)]) -> Vec<u8> {
    let mut out = Vec::new();
    for (mode, name, n) in entries {
        out.extend(format!("{mode} {name}\0").bytes());
        out.extend(id(*n));
    }
    out
}

#[test]
fn trees_that_never_end_fail() {
    let mut s = store(&[&[(1, whole(TREE, &tree(&[("40000", "a", 1)])))]]);
    assert_eq!(failure(s.compare(&id(0), &id(1))), "folders are nested too deeply");
}

#[test]
fn a_small_history_cannot_list_endless_files() {
    // Ten folders that each hold the next one ten times over.
    let names = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
    let mut all = vec![(1, whole(3, b"x"))];
    for n in 2..14u8 {
        let mode = if n == 2 { "100644" } else { "40000" };
        all.push((n, whole(TREE, &tree(&names.map(|name| (mode, name, n - 1))))));
    }
    let mut s = store(&[&all]);
    assert_eq!(failure(s.compare(&id(0), &id(13))), "too many files to show");
}

#[test]
fn names_no_folder_could_hold_are_refused() {
    for name in ["", "a/b", ".", "..", ".git"] {
        let mut s = store(&[&[(1, whole(TREE, &tree(&[("100644", name, 2)])))]]);
        assert_eq!(failure(s.compare(&id(0), &id(1))), "bad tree", "{name}");
    }
}

#[test]
fn a_tag_of_itself_fails() {
    let mut s = store(&[&[(1, whole(TAG, format!("object {}\n", hex(&id(1))).as_bytes()))]]);
    assert_eq!(failure(s.commit(&id(1))), "bad tag");
}

#[test]
fn history_continues_once_a_commit_that_was_missing_arrives() {
    let commit = |parent: Option<u8>| {
        let parent = parent.map_or(String::new(), |p| format!("parent {}\n", hex(&id(p))));
        whole(COMMIT, format!("tree {}\n{parent}author A <a> 1 +0\ncommitter A <a> 1 +0\n\nx\n", hex(&id(9))).as_bytes())
    };
    let count = |s: &mut Store| s.log(&[id(2)], 10).ok().unwrap().split(|&b| b == b'\n').count() - 1;
    let mut s = store(&[&[(2, commit(Some(1)))]]);
    s.absent.insert(id(1));
    assert_eq!(count(&mut s), 1);
    // Git repacked: the commit was looked for as a loose file, then found in a new pack.
    let mut s = store(&[&[(2, commit(Some(1)))], &[(1, commit(None))]]);
    s.absent.insert(id(1));
    assert_eq!(count(&mut s), 2);
    assert_eq!(s.merge_base(&id(1), &id(2)).ok().unwrap(), id(1));
}

#[test]
fn random_damage_never_panics() {
    let delta = on(1, COPY);
    let folder = whole(TREE, &tree(&[("100644", "a", 1), ("40000", "b", 4)]));
    let (data, idx) = pack(&[(1, whole(3, b"hello")), (2, delta), (3, folder), (4, whole(TREE, &tree(&[("100644", "c", 1)])))]);
    let mut seed = 1u32;
    let mut random = |n: usize| {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (seed >> 8) as usize % n
    };
    for _ in 0..20000 {
        let (mut data, mut idx) = (data.clone(), idx.clone());
        for _ in 0..=random(3) {
            let at = random(data.len());
            data[at] = random(256) as u8;
            // Most of an index is its fan-out table, so aim past it half the time.
            let at = if random(2) == 0 { random(idx.len()) } else { 1028 + random(idx.len() - 1028) };
            idx[at] = random(256) as u8;
        }
        let Ok(p) = Pack::new(idx, data.len() as u64) else { continue };
        PACKS.with_borrow_mut(|all| *all = vec![data]);
        let mut s = Store { packs: vec![p], ..Store::default() };
        for n in 1..5 {
            let _ = s.get(&id(n));
            let _ = s.commit(&id(n));
        }
        let _ = s.compare(&id(3), &id(4));
    }
}
