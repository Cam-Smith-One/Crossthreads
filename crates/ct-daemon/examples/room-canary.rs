//! An isolated room server for a live client acceptance test. Uses the production
//! daemon and an empty in-memory store, without starting the local indexer.
use std::io::Write;
use std::net::TcpListener;

use anyhow::Result;
use ct_daemon::Daemon;
use ct_embed::HashEmbedder;
use ct_store::Store;

fn main() -> Result<()> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let key = std::env::var("CROSSTHREADS_LOCAL_KEY")?;
    anyhow::ensure!(!key.is_empty(), "set a fresh local key for this run");
    let daemon = Daemon::new(Store::open_in_memory()?, Box::new(HashEmbedder::default()))
        .with_local_key(key);
    println!("{}", listener.local_addr()?);
    std::io::stdout().flush()?;
    daemon.serve(listener)
}
