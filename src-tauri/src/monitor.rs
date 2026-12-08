use crate::border::Border;
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub(crate) struct Monitor {
    pub id: String,
    pub name: String,
    pub border: Border,
    pub width: i32,
    pub height: i32,
}
