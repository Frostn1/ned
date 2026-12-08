use crate::border::Border;
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub(crate) struct Monitor {
    pub id: String,
    pub name: String,
    pub model: String,
    pub scale: f64,
    pub primary: bool,
    pub border: Border,
    pub width: i32,
    pub height: i32,
}

pub(crate) fn unique_models(monitors: &mut [Monitor]) {
    let models: Vec<_> = monitors
        .iter()
        .map(|monitor| monitor.model.clone())
        .collect();
    for model in models {
        let mut matches: Vec<_> = monitors
            .iter()
            .enumerate()
            .filter(|(_, monitor)| monitor.model == model)
            .map(|(index, monitor)| (index, monitor.border.left))
            .collect();
        if matches.len() < 2 {
            continue;
        }
        matches.sort_by_key(|(_, left)| *left);
        for (number, (index, _)) in matches.into_iter().enumerate() {
            monitors[index].model = format!("{} {}", model, number + 1);
        }
    }
}
